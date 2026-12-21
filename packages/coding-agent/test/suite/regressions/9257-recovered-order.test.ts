import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { afterEach, expect, it } from "vitest";
import { SessionManager } from "../../../src/core/session-manager.ts";
import { getMessageText, type Harness } from "../harness.ts";
import { createBoundLifecycleHarness, runToAgentIdle } from "../lifecycle-test-harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	for (const harness of harnesses.splice(0).reverse()) harness.cleanup();
});

it("persists hidden environment context before a recovered ticketed delivery", async () => {
	const harness = await createBoundLifecycleHarness({
		environmentContext: true,
		persistSession: true,
	});
	harnesses.push(harness);
	harness.setResponses([fauxAssistantMessage("done")]);
	const source = harness.session.workObligations.open("task:test", "children");
	const ticket = source.transfer("omo-wake-queue:test").ticket();

	await runToAgentIdle(harness, () =>
		harness.session.sendCustomMessage(
			{
				customType: "senpi-task.completion",
				content: "delivery",
				display: false,
			},
			{ triggerTurn: true, ticket },
		),
	);

	const entries = await harness.sessionManager.getEntries();
	const customTypes = entries.filter((entry) => entry.type === "custom_message").map((entry) => entry.customType);
	expect(customTypes.slice(-2)).toEqual(["environment-context", "senpi-task.completion"]);

	const providerText = (harness.faux.getCallLog()[0]?.context.messages ?? []).map(getMessageText).join("\n");
	expect(providerText).toContain("<environment_context>");
	expect(providerText).toContain("delivery");

	const sessionFile = harness.sessionManager.getSessionFile();
	if (!sessionFile) throw new Error("persisted harness has no session file");
	const reopened = await SessionManager.open(sessionFile).buildSessionContext();
	const reopenedTypes = reopened.messages
		.filter((message) => message.role === "custom")
		.map((message) => message.customType);
	expect(reopenedTypes.slice(-2)).toEqual(["environment-context", "senpi-task.completion"]);
});

const echo: AgentTool = {
	name: "echo",
	label: "Echo",
	description: "Echo the arguments back",
	parameters: Type.Object({ value: Type.String() }),
	execute: async (_id, params) => ({
		content: [{ type: "text", text: String((params as { value: string }).value) }],
		details: {},
	}),
};

const messageSequence = (entries: Awaited<ReturnType<Harness["sessionManager"]["getEntries"]>>) =>
	entries
		.filter(
			(entry) =>
				(entry.type === "message" && (entry.message.role === "user" || entry.message.role === "toolResult")) ||
				(entry.type === "custom_message" && entry.customType === "senpi-task.mixed"),
		)
		.map((entry) => {
			if (entry.type === "custom_message") return `custom:${entry.customType}`;
			if (entry.type !== "message") throw new Error("unexpected entry");
			return entry.message.role === "user"
				? `user:${getMessageText(entry.message)}`
				: `toolResult:${getMessageText(entry.message)}`;
		});

it("keeps a mixed pending user and ticketed custom batch ordered on disk", async () => {
	let activeSession: Harness["session"] | undefined;
	let mixedTicket: string | undefined;
	const mixedEcho: AgentTool = {
		...echo,
		execute: async (_id, params) => {
			if (!activeSession || !mixedTicket) throw new Error("mixed batch was not initialized");
			activeSession.setSteeringMode("all");
			await activeSession.steer("user steer");
			await activeSession.sendCustomMessage(
				{
					customType: "senpi-task.mixed",
					content: "mixed delivery",
					display: false,
				},
				{ triggerTurn: true, deliverAs: "steer", ticket: mixedTicket },
			);
			return {
				content: [{ type: "text", text: String((params as { value: string }).value) }],
				details: {},
			};
		},
	};
	const harness = await createBoundLifecycleHarness({
		persistSession: true,
		tools: [mixedEcho],
	});
	harnesses.push(harness);
	activeSession = harness.session;
	const source = activeSession.workObligations.open("task:mixed", "children");
	mixedTicket = source.transfer("omo-wake-queue:mixed").ticket();
	harness.setResponses([
		fauxAssistantMessage([{ ...fauxToolCall("echo", { value: "tool-input" }), id: "call-9257" }], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("reply"),
	]);

	await runToAgentIdle(harness, () =>
		activeSession ? activeSession.prompt("user prompt") : Promise.reject(new Error("session unavailable")),
	);
	const sessionFile = harness.sessionManager.getSessionFile();
	if (!sessionFile) throw new Error("persisted harness has no session file");
	const reopened = await SessionManager.open(sessionFile).buildSessionContext();
	expect(messageSequence(await harness.sessionManager.getEntries())).toEqual([
		"user:user prompt",
		"toolResult:tool-input",
		"user:user steer",
		"custom:senpi-task.mixed",
	]);
	expect(
		reopened.messages
			.filter((message) => message.role === "user" || message.role === "toolResult" || message.role === "custom")
			.map((message) =>
				message.role === "user"
					? `user:${getMessageText(message)}`
					: message.role === "toolResult"
						? `toolResult:${getMessageText(message)}`
						: `custom:${message.customType}`,
			),
	).toEqual(["user:user prompt", "toolResult:tool-input", "user:user steer", "custom:senpi-task.mixed"]);
});

it("preserves mixed batch order after abort and recovery without duplicates", async () => {
	let activeSession: Harness["session"] | undefined;
	let mixedTicket: string | undefined;
	let releaseTool: () => void = () => {};
	let signalToolStarted: () => void = () => {};
	const toolStarted = new Promise<void>((resolve) => {
		signalToolStarted = resolve;
	});
	const toolReleased = new Promise<void>((resolve) => {
		releaseTool = resolve;
	});
	const mixedEcho: AgentTool = {
		...echo,
		execute: async (_id, params) => {
			if (!activeSession || !mixedTicket) throw new Error("mixed batch was not initialized");
			activeSession.setSteeringMode("all");
			await activeSession.steer("user steer");
			await activeSession.sendCustomMessage(
				{
					customType: "senpi-task.mixed",
					content: "mixed delivery",
					display: false,
				},
				{ triggerTurn: true, deliverAs: "steer", ticket: mixedTicket },
			);
			signalToolStarted();
			await toolReleased;
			return {
				content: [{ type: "text", text: String((params as { value: string }).value) }],
				details: {},
			};
		},
	};
	const harness = await createBoundLifecycleHarness({
		persistSession: true,
		tools: [mixedEcho],
	});
	harnesses.push(harness);
	activeSession = harness.session;
	const source = activeSession.workObligations.open("task:mixed", "children");
	mixedTicket = source.transfer("omo-wake-queue:mixed").ticket();
	harness.setResponses([
		fauxAssistantMessage([{ ...fauxToolCall("echo", { value: "tool-input" }), id: "call-9257" }], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("recovered"),
	]);

	const promptPromise = activeSession.prompt("user prompt");
	await toolStarted;
	const abortPromise = activeSession.abort();
	const recoveryPromise = activeSession.prompt("recovery", {
		streamingBehavior: "steer",
	});
	releaseTool();
	await Promise.all([promptPromise, abortPromise, recoveryPromise]);
	const entries = await harness.sessionManager.getEntries();
	const sequence = messageSequence(entries);
	expect(sequence).toContain("user:user steer");
	expect(sequence).toContain("custom:senpi-task.mixed");
	expect(sequence.filter((value) => value === "custom:senpi-task.mixed")).toHaveLength(1);
	const sessionFile = harness.sessionManager.getSessionFile();
	if (!sessionFile) throw new Error("persisted harness has no session file");
	const reopened = await SessionManager.open(sessionFile).buildSessionContext();
	const reopenedSequence = reopened.messages
		.filter((message) => message.role === "user" || message.role === "toolResult" || message.role === "custom")
		.map((message) =>
			message.role === "user"
				? `user:${getMessageText(message)}`
				: message.role === "toolResult"
					? `toolResult:${getMessageText(message)}`
					: `custom:${message.customType}`,
		);
	expect(reopenedSequence).toEqual([
		"user:user prompt",
		"toolResult:Tool execution aborted",
		"user:recovery",
		"user:user steer",
		"custom:senpi-task.mixed",
	]);
	expect(reopenedSequence.filter((value) => value === "custom:senpi-task.mixed")).toHaveLength(1);
});

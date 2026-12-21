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

const macrotask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

it("keeps mixed pending message roles ordered across two live ticket admissions", async () => {
	const harness = await createBoundLifecycleHarness({
		persistSession: true,
		tools: [echo],
		extensionFactories: [
			(pi) => {
				pi.on("message_end", async () => {
					for (let index = 0; index < 4; index++) await macrotask();
				});
			},
		],
	});
	harnesses.push(harness);
	harness.setResponses([
		fauxAssistantMessage([{ ...fauxToolCall("echo", { value: "tool-input" }), id: "call-9257" }], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("first reply"),
		fauxAssistantMessage("second reply"),
	]);

	const firstSource = harness.session.workObligations.open("task:first", "children");
	const firstTicket = firstSource.transfer("omo-wake-queue:first").ticket();
	const secondSource = harness.session.workObligations.open("task:second", "children");
	const secondTicket = secondSource.transfer("omo-wake-queue:second").ticket();
	let firstAdmission: Promise<void> | undefined;
	let secondAdmission: Promise<void> | undefined;
	const unsubscribe = harness.session.subscribe((event) => {
		if (event.type !== "message_end" || event.message.role !== "toolResult" || firstAdmission !== undefined) return;
		firstAdmission = harness.session.sendCustomMessage(
			{
				customType: "senpi-task.first",
				content: "first delivery",
				display: false,
			},
			{ triggerTurn: true, ticket: firstTicket },
		);
	});
	try {
		await harness.session.prompt("user prompt");
		await firstAdmission;
		secondAdmission = harness.session.sendCustomMessage(
			{
				customType: "senpi-task.second",
				content: "second delivery",
				display: false,
			},
			{ triggerTurn: true, ticket: secondTicket },
		);
		await secondAdmission;
		await runToAgentIdle(harness, async () => {});
	} finally {
		unsubscribe();
	}

	const entries = await harness.sessionManager.getEntries();
	const sequence = entries
		.filter(
			(entry) =>
				entry.type === "message" ||
				(entry.type === "custom_message" &&
					(entry.customType === "senpi-task.first" || entry.customType === "senpi-task.second")),
		)
		.map((entry) => {
			if (entry.type === "custom_message") return entry.customType;
			if (entry.type !== "message") return entry.type;
			if (entry.message.role === "user") return `user:${getMessageText(entry.message)}`;
			if (entry.message.role === "toolResult") return `toolResult:${getMessageText(entry.message)}`;
			return entry.message.role;
		});
	expect(sequence).toEqual([
		"user:user prompt",
		"assistant",
		"toolResult:tool-input",
		"senpi-task.first",
		"assistant",
		"senpi-task.second",
		"assistant",
	]);

	const providerCalls = harness.faux.getCallLog().map((call) =>
		call.context.messages.map((message) => {
			if (message.role === "user") return `user:${getMessageText(message)}`;
			if (message.role === "toolResult") return `toolResult:${getMessageText(message)}`;
			if (message.role === "assistant") return "assistant";
			return message.role;
		}),
	);
	expect(providerCalls).toEqual([
		["user:user prompt"],
		["user:user prompt", "assistant", "toolResult:tool-input", "user:first delivery"],
		[
			"user:user prompt",
			"assistant",
			"toolResult:tool-input",
			"user:first delivery",
			"assistant",
			"user:second delivery",
		],
	]);

	const sessionFile = harness.sessionManager.getSessionFile();
	if (!sessionFile) throw new Error("persisted harness has no session file");
	const reopened = await SessionManager.open(sessionFile).buildSessionContext();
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
	).toEqual(["user:user prompt", "toolResult:tool-input", "custom:senpi-task.first", "custom:senpi-task.second"]);
});

const deferred = (): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } => {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

it("flushes toolResult before a deferred ticket message starts", async () => {
	const held = deferred();
	const harness = await createBoundLifecycleHarness({
		persistSession: true,
		tools: [echo],
		extensionFactories: [
			(pi) => {
				pi.on("message_end", async (event) => {
					if (event.message.role === "toolResult") {
						queueMicrotask(() => queueMicrotask(held.resolve));
						await held.promise;
					}
				});
			},
		],
	});
	harnesses.push(harness);
	harness.setResponses([
		fauxAssistantMessage([{ ...fauxToolCall("echo", { value: "tool-input" }), id: "call-9257" }], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("reply"),
	]);
	const s = harness.session;
	const source = s.workObligations.open("task:mixed", "children");
	const ticket = source.transfer("omo-wake-queue:mixed").ticket();
	const ticketStarted = deferred();
	let admission: Promise<void> | undefined;
	const unsubscribe = s.subscribe((event) => {
		if (event.type === "message_end" && event.message.role === "toolResult")
			admission = s.sendCustomMessage(
				{
					customType: "senpi-task.mixed",
					content: "mixed delivery",
					display: false,
				},
				{ triggerTurn: true, ticket },
			);
		if (event.type === "message_start" && event.message.role === "custom")
			void (async () => {
				try {
					const entries = await harness.sessionManager.getEntries();
					expect(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult")).toBe(
						true,
					);
					ticketStarted.resolve();
				} catch (error) {
					ticketStarted.reject(error);
				}
			})();
	});
	try {
		await s.prompt("user prompt");
		await admission;
		await ticketStarted.promise;
	} finally {
		unsubscribe();
	}
});

it("preserves order after abort and steer recovery without duplicates", async () => {
	const harness = await createBoundLifecycleHarness({
		persistSession: true,
		tools: [echo],
	});
	harnesses.push(harness);
	harness.setResponses([
		fauxAssistantMessage([{ ...fauxToolCall("echo", { value: "tool-input" }), id: "call-9257" }], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("first reply"),
		fauxAssistantMessage("second reply"),
	]);

	const s = harness.session;
	const firstTicket = s.workObligations.open("task:first", "children").transfer("queue:first").ticket();
	const secondTicket = s.workObligations.open("task:second", "children").transfer("queue:second").ticket();
	let firstAdmission: Promise<void> | undefined;
	let secondAdmission: Promise<void> | undefined;
	let aborted = false;
	const unsubscribe = s.subscribe((event) => {
		if (event.type === "message_end" && event.message.role === "toolResult" && firstAdmission === undefined) {
			firstAdmission = s.sendCustomMessage(
				{
					customType: "senpi-task.first",
					content: "first delivery",
					display: false,
				},
				{ triggerTurn: true, ticket: firstTicket },
			);
		}
		if (event.type === "message_start" && event.message.role === "custom" && !aborted) {
			aborted = true;
			void s.abort();
		}
	});
	try {
		await s.prompt("user prompt");
		await firstAdmission;
		secondAdmission = s.sendCustomMessage(
			{
				customType: "senpi-task.second",
				content: "second delivery",
				display: false,
			},
			{ triggerTurn: true, ticket: secondTicket },
		);
		await secondAdmission;
		await runToAgentIdle(harness, async () => {});
	} finally {
		unsubscribe();
	}

	const entries = await harness.sessionManager.getEntries();
	const sequence = entries
		.filter(
			(entry) =>
				(entry.type === "message" && (entry.message.role === "user" || entry.message.role === "toolResult")) ||
				(entry.type === "custom_message" &&
					(entry.customType === "senpi-task.first" || entry.customType === "senpi-task.second")),
		)
		.map((entry) => {
			if (entry.type === "custom_message") return entry.customType;
			if (entry.type !== "message") throw new Error("unexpected entry");
			return entry.message.role === "user"
				? `user:${getMessageText(entry.message)}`
				: `toolResult:${getMessageText(entry.message)}`;
		});
	expect(sequence).toEqual(["user:user prompt", "toolResult:tool-input", "senpi-task.first", "senpi-task.second"]);
	expect(sequence.filter((value) => value === "toolResult:tool-input")).toHaveLength(1);
});

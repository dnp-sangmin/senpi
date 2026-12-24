// Lane dec24-leak-tui-render: scripted provider for the TUI-on vs TUI-off footprint comparison. Synthetic content only.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { heapStats } from "bun:jsc";
import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";

const TOOLS = Number(process.env.LEAK_TOOLS_PER_TURN ?? "6");
const DELTA_MS = Number(process.env.LEAK_DELTA_MS ?? "4");
/** `bash` makes every other call a shell command, the way real work mixes reads and commands. */
const MIX = process.env.LEAK_TOOL_MIX ?? "read";
/** One line per model request: a hash of the messages sent, with this run's folders replaced by placeholders. */
const REQUESTS = process.env.LEAK_REQUESTS_FILE ?? "";
/** A reopened session continues the turn count of the process before it. */
const TURN_OFFSET = Number(process.env.LEAK_TURN_OFFSET ?? "0");
const SIGNAL = process.env.LEAK_SIGNAL_FILE ?? "";
const STATS = process.env.LEAK_STATS_FILE ?? "";
/** On these turns the final answer stops halfway and waits for Escape, so every run is cut at the same word. */
const HOLD = (process.env.LEAK_HOLD_TURNS ?? "").split(",").filter(Boolean).map(Number);
/** Requests of two messages or fewer are the host's own, not a turn's; their text is kept to tell what asked for them. */
const AUX = process.env.LEAK_AUX_FILE ?? "";
const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The harness writes the same names; long distinct names keep the built-in loop guard from reading the calls as one loop. */
const FILES = 40;
const mix = (value: number) => (Math.imul(value + 1, 2654435761) >>> 0).toString(36);
const fileName = (index: number) => `d/${mix(index)}${mix(index + 1000)}${mix(index + 2000)}.txt`;

function rng(seed: number): () => number {
	let state = seed >>> 0 || 1;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state;
	};
}
function words(next: () => number, count: number): string {
	const out: string[] = [];
	for (let index = 0; index < count; index++) out.push(next().toString(36));
	return out.join(" ");
}
function finalText(turn: number): string {
	const next = rng(turn * 7919 + 17);
	const code = Array.from(
		{ length: 40 },
		(_, i) => `const v${turn}_${i} = compute_${next().toString(36)}(${next() % 1000}, "${next().toString(16)}"); // ${words(next, 4)}`,
	).join("\n");
	const rows = Array.from({ length: 8 }, (_, i) => `| ${i} | ${next().toString(36)} | ${words(next, 3)} |`).join("\n");
	const bullets = Array.from({ length: 6 }, () => `- ${words(next, 12)}`);
	return [`## Result of run ${turn}`, "", words(next, 60), "", ...bullets, "", "```ts", code, "```", "", "| n | id | note |", "|---|---|---|", rows, "", `LEAKDONE-${turn}`].join("\n");
}
function patchText(turn: number, step: number): string {
	const next = rng(turn * 7001 + step);
	const body = Array.from({ length: 110 }, (_, i) => "+" + i + " " + words(next, 10)).join("\n");
	return "*** Begin Patch\n*** Add File: added/run-" + turn + "-" + step + ".txt\n" + body + "\n*** End Patch";
}
function assistantTurnsSinceUser(context: TranscriptContext): number {
	let count = 0;
	for (let index = context.messages.length - 1; index >= 0; index--) {
		const role = context.messages[index]?.role;
		if (role === "user") break;
		if (role === "assistant") count++;
	}
	return count;
}

function textOf(message: TranscriptContext["messages"][number]): string {
	const content: unknown = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part: { type?: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

/** The system text names the checkout once; the main checkout's folder is called `senpi-base`, the patch's `senpi`. */
const sameCheckout = (text: string): string => text.split("/wt/senpi-base").join("/wt/senpi");

let requests = 0;
function fingerprint(messages: TranscriptContext["messages"]): string {
	// `runtimeItemKey` is a random id the session gives each tool call block; it is the only field that differs between runs.
	let canonical = JSON.stringify(
		messages.map((message) => [message.role, message.content]),
		(key, value) => (key === "runtimeItemKey" ? undefined : value),
	);
	for (const [folder, name] of [[process.cwd(), "<CWD>"], [process.env.HOME ?? "", "<HOME>"]] as const) {
		if (folder) canonical = canonical.split(folder).join(name);
	}
	return createHash("sha256").update(sameCheckout(canonical)).digest("hex").slice(0, 16);
}

/**
 * Hashing the whole request on every call costs time that grows with the session and would show up as stalls. Each
 * request records its message count, its text length and a hash of its first two and last three messages (every
 * message is among the last three of the request after it appears). `recordWholeRequest` hashes all of the last one.
 */
let lastContext: TranscriptContext | undefined;
let wholeRecordedFor = 0;
function recordRequest(context: TranscriptContext, turn: number, step: number): void {
	if (!REQUESTS) return;
	lastContext = context;
	const messages = context.messages;
	let chars = 0;
	for (const [index, message] of messages.entries()) chars += (index < 2 ? sameCheckout(textOf(message)) : textOf(message)).length;
	const sha = fingerprint([...messages.slice(0, 2), ...messages.slice(-3)]);
	appendFileSync(REQUESTS, `${JSON.stringify({ n: ++requests, turn, step, messages: messages.length, chars, sha })}\n`);
}

/** The harness asks for the whole-request hash once, after the last turn, by creating `<requests file>.whole`. */
function recordWholeRequest(): void {
	if (!REQUESTS || lastContext === undefined || wholeRecordedFor === requests) return;
	if (!existsSync(`${REQUESTS}.whole`)) return;
	wholeRecordedFor = requests;
	const messages = lastContext.messages;
	appendFileSync(REQUESTS, `${JSON.stringify({ whole: true, n: requests, messages: messages.length, sha: fingerprint(messages) })}\n`);
	if (SIGNAL) appendFileSync(SIGNAL, "whole\n");
}

async function run(stream: AssistantMessageEventStream, model: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) {
	const users = context.messages.filter((message) => message.role === "user");
	const prompts = users.map((message) => /^run (\d+)/.exec(textOf(message))?.[1]).filter((value) => value !== undefined);
	const turn = prompts.length > 0 ? Number(prompts.at(-1)) : users.length;
	const step = assistantTurnsSinceUser(context);
	recordRequest(context, turn, step);
	if (AUX && context.messages.length <= 2) appendFileSync(`${AUX}.${process.pid}`, `${JSON.stringify({ turn, step, texts: context.messages.map((message) => [message.role, textOf(message).slice(0, 400)]) })}\n`);
	const summarizing = /# Instructions|The messages above are/.test(textOf(users.at(-1) ?? { role: "user", content: "" } as never));
	const base = { role: "assistant" as const, api: model.api, provider: model.provider, model: model.id, usage: USAGE, timestamp: Date.now() };
	const partial: AssistantMessage = { ...base, content: [], stopReason: "stop" };
	const fail = () => {
		const aborted: AssistantMessage = { ...base, content: [], stopReason: "aborted", errorMessage: "aborted" };
		stream.push({ type: "error", reason: "aborted", error: aborted });
		stream.end(aborted);
	};
	stream.push({ type: "start", partial: { ...partial } });
	const emitText = async (text: string, chunk: number, holdAt = Number.POSITIVE_INFINITY): Promise<boolean> => {
		partial.content = [{ type: "text", text: "" }];
		stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial } });
		for (let at = 0; at < text.length; at += chunk) {
			if (at >= holdAt) {
				if (SIGNAL) appendFileSync(SIGNAL, `hold ${turn}\n`);
				while (!options?.signal?.aborted) await pause(20);
			}
			if (options?.signal?.aborted) return false;
			const delta = text.slice(at, at + chunk);
			partial.content = [{ type: "text", text: text.slice(0, at + chunk) }];
			stream.push({ type: "text_delta", contentIndex: 0, delta, partial: { ...partial } });
			await pause(DELTA_MS);
		}
		stream.push({ type: "text_end", contentIndex: 0, content: text, partial: { ...partial } });
		return true;
	};
	if (summarizing) {
		const summary = "## Summary\n\nThe user ran scripted turns that read files and reported results.";
		if (!(await emitText(summary, 4000))) return fail();
		const message: AssistantMessage = { ...base, content: [{ type: "text", text: summary }], stopReason: "stop" };
		stream.push({ type: "done", reason: "stop", message });
		stream.end(message);
		return;
	}
	if (step < TOOLS) {
		const next = rng(turn * 104729 + step);
		const lead = `Step ${step + 1} of run ${turn}: reading the next slice (${words(next, 6)}).`;
		if (!(await emitText(lead, 24))) return fail();
		const file = fileName((turn * 7 + step * 13) % FILES);
		const other = MIX === "patch" || (MIX !== "read" && step % 2 === 1) ? MIX : "read";
		const args: Record<string, string> =
			other === "patch"
				? { input: patchText(turn, step) }
				: other === "bash"
				? { command: `head -n 200 ${file}` }
				: other === "eval"
					? { language: "js", summary: `probe ${turn}-${step}`, code: `print("probe ${turn}-${step} " + "x".repeat(1500))` }
					: { path: file };
		const call = { type: "toolCall" as const, id: `leak-${turn}-${step}-${next().toString(36)}`, name: other === "patch" ? "apply_patch" : other, arguments: args };
		partial.content = [{ type: "text", text: lead }, { ...call, arguments: {} }];
		stream.push({ type: "toolcall_start", contentIndex: 1, partial: { ...partial } });
		stream.push({ type: "toolcall_delta", contentIndex: 1, delta: JSON.stringify(args), partial: { ...partial } });
		partial.content = [{ type: "text", text: lead }, call];
		stream.push({ type: "toolcall_end", contentIndex: 1, toolCall: call, partial: { ...partial } });
		const message: AssistantMessage = { ...base, content: partial.content, stopReason: "toolUse" };
		stream.push({ type: "done", reason: "toolUse", message });
		stream.end(message);
		return;
	}
	const text = finalText(turn);
	if (!(await emitText(text, 48, HOLD.includes(turn) ? text.length / 2 : undefined))) return fail();
	const message: AssistantMessage = { ...base, content: [{ type: "text", text }], stopReason: "stop" };
	stream.push({ type: "done", reason: "stop", message });
	stream.end(message);
}

export default function (pi: ExtensionAPI) {
	pi.registerProvider("leakbench", {
		name: "leakbench",
		baseUrl: "http://localhost:0",
		apiKey: "bench-key",
		api: "openai-responses",
		streamSimple: (model, context, options) => {
			const stream = createAssistantMessageEventStream();
			void run(stream, model, context, options);
			return stream;
		},
		models: [
			{
				id: "gpt-5-bench",
				name: "leakbench",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 200_000_000,
				maxTokens: 32_000,
			},
		],
	});
	pi.on("session_start", () => {
		if (SIGNAL) appendFileSync(SIGNAL, "start\n");
	});
	let ended = TURN_OFFSET;
	// The longest stall since the last record: how late a 10 ms timer ran, counted only up to the CPU time this process
	// used meanwhile. On a loaded host a late timer with little CPU used is the scheduler's doing, not a blocked loop.
	const cpuNow = () => {
		const cpu = process.cpuUsage();
		return (cpu.user + cpu.system) / 1000;
	};
	let lastTick = performance.now();
	let lastCpuMs = cpuNow();
	let longestStallMs = 0;
	let longestLateMs = 0;
	setInterval(() => {
		const now = performance.now();
		const cpuMs = cpuNow();
		const late = now - lastTick - 10;
		longestLateMs = Math.max(longestLateMs, late);
		longestStallMs = Math.max(longestStallMs, Math.min(late, cpuMs - lastCpuMs));
		lastTick = now;
		lastCpuMs = cpuMs;
	}, 10).unref();
	const writeStats = () => {
		if (!STATS) return;
		const stallMs = Math.round(longestStallMs);
		const lateMs = Math.round(longestLateMs);
		const cpu = process.cpuUsage();
		Bun.gc(true);
		const usage = process.memoryUsage();
		const heap = heapStats();
		appendFileSync(STATS, `${JSON.stringify({ turn: ended, at: Math.round(process.uptime()), heapUsed: usage.heapUsed, external: usage.external, arrayBuffers: usage.arrayBuffers, heapSize: heap.heapSize, extraMemorySize: heap.extraMemorySize, objectCount: heap.objectCount, cpuMs: Math.round((cpu.user + cpu.system) / 1000), stallMs, lateMs })}\n`);
		lastTick = performance.now();
		lastCpuMs = cpuNow();
		longestStallMs = 0;
		longestLateMs = 0;
	};
	pi.on("session_compact", () => {
		if (SIGNAL) appendFileSync(SIGNAL, "compact\n");
	});
	pi.on("agent_end", () => {
		ended++;
		writeStats();
		if (SIGNAL) appendFileSync(SIGNAL, `end ${ended}\n`);
	});
	// An opened session has no turns: `LEAK_IDLE_GC_S` collects and records the live heap every that many seconds instead.
	const idleGcSeconds = Number(process.env.LEAK_IDLE_GC_S ?? "0");
	if (idleGcSeconds > 0) setInterval(writeStats, idleGcSeconds * 1000).unref();
	if (REQUESTS) setInterval(recordWholeRequest, 1000).unref();
}

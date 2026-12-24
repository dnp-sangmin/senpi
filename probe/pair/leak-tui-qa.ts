// Lane dec24-leak-tui-render: one scripted TUI session for the before/after stability table.
// It records what the lead's seven criteria compare: the requests sent to the model, the saved session, the text the
// terminal ends up showing, the turns that ended, CPU, the longest event-loop stall and memory.
//
//   bun leak-tui-qa.ts --wt <checkout> --label after-1 --turns 60 --scenario plain
//   scenarios: plain | cancel (Escape during turns 5 and 12) | compact (/compact after turn 8)
//              | reopen (stop after turn 8, start again with --continue) | resize (120x40 after turn 6, back after 10)
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
	const index = argv.indexOf(`--${name}`);
	return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const scenario = opt("scenario", "plain");
const turns = Number(opt("turns", "60"));
const cols = Number(opt("cols", "200"));
const rows = Number(opt("rows", "50"));
const settleMs = Number(opt("settle-ms", "3000"));
const idleS = Number(opt("idle", "60"));
const capMb = Number(opt("cap-mb", "2000"));
const label = opt("label", scenario);
const wt = resolve(opt("wt", "."));
const outDir = resolve(opt("out", "./qa"));
const base = resolve(opt("tmp", "./tmp"));
const keep = argv.includes("--keep");
const { readProcessFootprint } = await import(join(wt, "packages/coding-agent/src/core/process-footprint.ts"));
const { default: xterm } = await import(join(wt, "node_modules/@xterm/headless/lib-headless/xterm-headless.js"));
const cli = join(wt, "packages/coding-agent/src/cli.ts");
// The provider lives in the checkout's gitignored `local-ignore/`, so several runs can share it and the tree stays clean.
const provider = join(wt, "local-ignore/leak-tui/leak-tui-provider.ts");
const providerSource = readFileSync(join(import.meta.dirname, "leak-tui-provider.ts"), "utf8");
mkdirSync(join(wt, "local-ignore/leak-tui"), { recursive: true });
if (!existsSync(provider) || readFileSync(provider, "utf8") !== providerSource) writeFileSync(provider, providerSource);

mkdirSync(outDir, { recursive: true });
mkdirSync(base, { recursive: true });
const root = mkdtempSync(join(base, "q"));
const agentDir = join(root, "a");
const cwd = join(root, "p");
mkdirSync(agentDir, { recursive: true, mode: 0o700 });
mkdirSync(join(cwd, "d"), { recursive: true });
let seed = 12345;
const hex = () => {
	seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
	return seed.toString(16).padStart(8, "0");
};
const mix = (value: number) => (Math.imul(value + 1, 2654435761) >>> 0).toString(36);
for (let index = 0; index < 40; index++) {
	const lines = Array.from({ length: 400 }, (_, i) => `L${String(i + 1).padStart(4, "0")} ${hex()}${hex()} ${hex()}${hex()} ${hex()}${hex()} ${hex()}${hex()}`);
	writeFileSync(join(cwd, `d/${mix(index)}${mix(index + 1000)}${mix(index + 2000)}.txt`), lines.join("\n"));
}
writeFileSync(join(agentDir, "trust.json"), `${JSON.stringify({ [cwd]: true })}\n`);
const signal = join(root, "signal.txt");
const stats = join(root, "stats.jsonl");
const requests = join(root, "requests.jsonl");
for (const file of [signal, stats, requests]) writeFileSync(file, "");
const ptyLog = join(outDir, `${label}.pty`);
writeFileSync(ptyLog, "");
const passed = Object.fromEntries(
	Object.entries(process.env).filter((pair): pair is [string, string] => /^(LEAK_|PI_TUI_)/.test(pair[0]) && pair[1] !== undefined),
);
const env = (turnOffset: number): Record<string, string> => ({
	...passed,
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	LANG: "en_US.UTF-8",
	TERM: "xterm-256color",
	COLORTERM: "truecolor",
	USER: process.env.USER ?? "bench",
	SHELL: "/bin/zsh",
	HOME: root,
	TMPDIR: root,
	SENPI_CODING_AGENT_DIR: agentDir,
	SENPI_TELEMETRY_DISABLED: "1",
	SENPI_MEMORY_REPORT: "1",
	LEAK_SIGNAL_FILE: signal,
	LEAK_STATS_FILE: stats,
	LEAK_REQUESTS_FILE: requests,
	LEAK_IDLE_GC_S: "20",
	LEAK_HOLD_TURNS: scenario === "cancel" ? "5,12" : "",
	LEAK_TURN_OFFSET: String(turnOffset),
});
const common = ["-e", provider, "--provider", "leakbench", "--model", "gpt-5-bench", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-themes", "--offline", ...(process.env.LEAK_CLI_ARGS?.split(" ") ?? [])];

let written = 0;
const sizes: { at: number; cols: number; rows: number }[] = [];
let proc: ReturnType<typeof Bun.spawn>;
const spawnTui = (turnOffset: number, extra: string[] = []) => {
	proc = Bun.spawn([process.execPath, cli, ...common, ...extra], {
		cwd,
		env: env(turnOffset),
		terminal: {
			cols,
			rows,
			data: (_terminal, data) => {
				appendFileSync(ptyLog, data);
				written += data.byteLength;
			},
		},
	});
};
const footprintMb = () => Math.round(((readProcessFootprint(proc.pid)?.bytes ?? Number.NaN) / 1048576) * 10) / 10;
const signals = () => readFileSync(signal, "utf8").split("\n").filter(Boolean);
async function waitFor(done: (lines: string[]) => boolean, ms: number, what: string): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (done(signals())) return;
		if (stopped !== undefined) throw new Error(stopped);
		if (proc.exitCode !== null || proc.signalCode !== null) {
			throw new Error(`process exited ${proc.exitCode ?? proc.signalCode} while waiting for ${what}`);
		}
		await sleep(100);
	}
	throw new Error(`timeout waiting for ${what}`);
}
const type = async (text: string) => {
	proc.terminal?.write(text);
	await sleep(250);
	proc.terminal?.write("\r");
};
let stopped: string | undefined;
// The lead withdrew the waits on memory pressure (12/24 14:3x, the owner's rule): the level is recorded with the result.
// A run still ends at the critical level or above the footprint cap.
let maxPressureLevel = 1;
const guard = setInterval(async () => {
	if (stopped !== undefined) return;
	const level = Number((await Bun.$`sysctl -n kern.memorystatus_vm_pressure_level`.nothrow().text()).trim());
	maxPressureLevel = Math.max(maxPressureLevel, level || 1);
	if (footprintMb() > capMb) stopped = `footprint above ${capMb} MB`;
	else if (level >= 4) stopped = `memory pressure level ${level}`;
	if (stopped !== undefined) proc.kill("SIGKILL");
}, 3000);

const samples: { turn: number; mb: number }[] = [];
const idle: number[] = [];
let failure: string | undefined;
let report: Record<string, unknown> = {};
const started = Date.now();
const loadAtStart = loadavg()[0] ?? Number.NaN;
try {
	spawnTui(0);
	await waitFor((lines) => lines.includes("start"), 900_000, "start");
	await sleep(5000);
	samples.push({ turn: 0, mb: footprintMb() });
	for (let turn = 1; turn <= turns; turn++) {
		await type(`run ${turn}`);
		if (scenario === "cancel" && (turn === 5 || turn === 12)) {
			await waitFor((lines) => lines.includes(`hold ${turn}`), 900_000, `hold ${turn}`);
			await sleep(300);
			proc.terminal?.write("\x1b");
		}
		await waitFor((lines) => lines.includes(`end ${turn}`), 900_000, `end ${turn}`);
		await sleep(settleMs);
		samples.push({ turn, mb: footprintMb() });
		if (scenario === "compact" && turn === 8) {
			await type("/compact");
			// The first Enter can be taken by the slash-command list; a second one on an empty editor does nothing.
			await sleep(1500);
			if (!signals().includes("compact")) proc.terminal?.write("\r");
			await waitFor((lines) => lines.includes("compact"), 900_000, "compact");
			await sleep(10_000);
		}
		if (scenario === "reopen" && turn === 8) {
			proc.kill("SIGTERM");
			await proc.exited;
			spawnTui(turn, ["--continue"]);
			await waitFor((lines) => lines.filter((line) => line === "start").length === 2, 900_000, "second start");
			await sleep(5000);
		}
		if (scenario === "resize" && (turn === 6 || turn === 10)) {
			const size = turn === 6 ? { cols: 120, rows: 40 } : { cols, rows };
			proc.terminal?.resize(size.cols, size.rows);
			sizes.push({ at: written, ...size });
			await sleep(1500);
		}
	}
	for (let waited = 0; waited < idleS; waited += 5) {
		await sleep(5000);
		idle.push(footprintMb());
	}
	// While an answer streams, senpi leaves rows that scrolled off stale and repaints them at the next key press
	// (setScrollbackReplayHold in packages/tui). A cursor key on the empty editor does nothing else.
	proc.terminal?.write("\x1b[C");
	await sleep(4000);
	writeFileSync(`${requests}.whole`, "");
	await waitFor((lines) => lines.includes("whole"), 300_000, "whole request hash");
	const before = new Set(new Bun.Glob("**/memory/*.json").scanSync({ cwd: root, dot: true, absolute: true }));
	process.kill(proc.pid, "SIGUSR2");
	for (let attempt = 0; attempt < 200; attempt++) {
		await sleep(100);
		const fresh = [...new Bun.Glob("**/memory/*.json").scanSync({ cwd: root, dot: true, absolute: true })].find((file) => !before.has(file));
		if (!fresh) continue;
		await sleep(300);
		const full = JSON.parse(readFileSync(fresh, "utf8"));
		report = { main: full.main, tuiRenderCache: full.tuiRenderCache, tuiTranscript: full.tuiTranscript, tui: full.tui, tuiCachesBytes: full.tuiCaches?.bytes, tuiCaches: full.tuiCaches, runtimeMessages: full.runtimeMessages, residentStore: full.residentStore };
		break;
	}
	await sleep(1500);
} catch (error) {
	if (stopped === undefined && proc.signalCode === "SIGKILL") stopped = "killed by the system (SIGKILL)";
	failure = stopped === undefined ? String(error) : `stopped: ${stopped}`;
}
clearInterval(guard);
proc.kill("SIGTERM");
const forced = setTimeout(() => proc.kill("SIGKILL"), 10_000);
await proc.exited;
clearTimeout(forced);

// What the terminal shows after the whole byte stream, scrollback included, at the sizes the run used.
const term = new xterm.Terminal({ cols, rows, scrollback: 200_000, allowProposedApi: true });
const bytes = readFileSync(ptyLog);
const feed = (chunk: Uint8Array) => new Promise<void>((done) => term.write(chunk, done));
let offset = 0;
for (const size of sizes) {
	await feed(bytes.subarray(offset, size.at));
	term.resize(size.cols, size.rows);
	offset = size.at;
}
await feed(bytes.subarray(offset));
const screen: string[] = [];
for (let index = 0; index < term.buffer.active.length; index++) screen.push(term.buffer.active.getLine(index)?.translateToString(true) ?? "");
while (screen.length > 0 && screen.at(-1) === "") screen.pop();
const placeholders = (text: string) => text.split(cwd).join("<CWD>").split(root).join("<ROOT>");
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
writeFileSync(join(outDir, `${label}.screen.txt`), `${screen.map(placeholders).join("\n")}\n`);

// The saved session, one line per entry: its kind, and for a message a hash of what it says.
const sessionLines: string[] = [];
let sessionBytes = 0;
for (const file of [...new Bun.Glob("**/*.jsonl").scanSync({ cwd: join(agentDir, "sessions"), dot: true, absolute: true })].sort()) {
	sessionBytes += statSync(file).size;
	for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
		const entry = JSON.parse(line);
		const content = JSON.stringify(entry.message?.content, (key, value) => (key === "runtimeItemKey" ? undefined : value));
		if (process.env.LEAK_RESULTS && entry.type === "message" && entry.message.role === "toolResult") require("node:fs").appendFileSync(`${process.env.LEAK_RESULTS}.${label}`, `${JSON.stringify(placeholders(content))}\n`);
		if (entry.type === "message") sessionLines.push(`message:${entry.message.role} ${sha(placeholders(content))}`);
		else if (entry.type === "custom_message") sessionLines.push(`custom_message:${entry.customType} ${sha(placeholders(JSON.stringify([entry.content, entry.display])))}`);
		else sessionLines.push(entry.type === "custom" ? `custom:${entry.customType}` : String(entry.type));
	}
}
writeFileSync(join(outDir, `${label}.session.txt`), `${sessionLines.join("\n")}\n`);
const requestLines = readFileSync(requests, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
writeFileSync(
	join(outDir, `${label}.requests.txt`),
	`${requestLines.map((line) => `${line.whole ? "whole" : `${line.turn}.${line.step}`} ${line.messages} ${line.chars ?? ""} ${line.sha}`).join("\n")}\n`,
);

const turnStats = readFileSync(stats, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const perTurn = turnStats.filter((stat, index) => index === 0 || stat.turn !== turnStats[index - 1].turn);
const slope = (points: readonly (readonly [number, number])[]): number => {
	const half = points.filter(([turn]) => turn > turns / 2);
	if (half.length < 2) return Number.NaN;
	const meanX = half.reduce((sum, [x]) => sum + x, 0) / half.length;
	const meanY = half.reduce((sum, [, y]) => sum + y, 0) / half.length;
	const over = half.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0);
	const under = half.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
	return Math.round((over / under) * 1000) / 1000;
};
const ended = signals().filter((line) => line.startsWith("end ")).length;
const toolOutcomes: Record<string, number> = {};
for (const file of [...new Bun.Glob("**/*.jsonl").scanSync({ cwd: join(agentDir, "sessions"), dot: true, absolute: true })])
	for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
		const entry = JSON.parse(line);
		if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
		const key = entry.message.toolName + (entry.message.isError ? ":error" : ":ok");
		toolOutcomes[key] = (toolOutcomes[key] ?? 0) + 1;
	}
const addedFiles = existsSync(join(cwd, "added")) ? [...new Bun.Glob("*").scanSync({ cwd: join(cwd, "added") })].length : 0;
const suspicious = screen.filter((line) => /\b(Error|TypeError|RangeError|Unhandled|Uncaught|panic)\b|\bat .+\.ts:\d+/.test(line));
const result = {
	label,
	scenario,
	wt,
	turns,
	cols,
	rows,
	settleMs,
	seconds: Math.round((Date.now() - started) / 1000),
	failure,
	maxPressureLevel,
	load1: { start: Math.round(loadAtStart * 10) / 10, end: Math.round((loadavg()[0] ?? Number.NaN) * 10) / 10 },
	turnsEnded: ended,
	toolOutcomes,
	addedFiles,
	suspiciousLines: suspicious.length,
	suspiciousSample: suspicious.slice(0, 5).map(placeholders),
	shaScreen: sha(screen.map(placeholders).join("\n")),
	screenLines: screen.length,
	shaSession: sha(sessionLines.join("\n")),
	sessionEntries: sessionLines.length,
	sessionMb: Math.round((sessionBytes / 1048576) * 10) / 10,
	shaRequests: sha(requestLines.map((line) => `${line.messages} ${line.chars ?? ""} ${line.sha}`).join("\n")),
	requests: requestLines.filter((line) => !line.whole).length,
	wholeRequestHashed: requestLines.some((line) => line.whole),
	longestLateMs: Math.max(0, ...turnStats.slice(1).map((stat) => stat.lateMs ?? 0)),
	cpuMs: (turnStats.at(-1)?.cpuMs ?? 0) - (turnStats[0]?.cpuMs ?? 0),
	// The first record covers startup (module loading, the first frame), so stalls are read from the second one on.
	longestStallMs: Math.max(0, ...turnStats.slice(1).map((stat) => stat.stallMs ?? 0)),
	stallsOver100Ms: turnStats.slice(1).filter((stat) => (stat.stallMs ?? 0) > 100).length,
	footprintMb: { first: samples[0]?.mb, last: samples.at(-1)?.mb, afterIdle: idle.at(-1) },
	jscHeapMb: { first: Math.round((perTurn[0]?.heapUsed ?? 0) / 104857.6) / 10, last: Math.round((perTurn.at(-1)?.heapUsed ?? 0) / 104857.6) / 10 },
	slopeMBperTurn: {
		footprintSecondHalf: slope(samples.map((sample) => [sample.turn, sample.mb] as const)),
		jscHeapSecondHalf: slope(perTurn.map((stat) => [stat.turn, stat.heapUsed / 1048576] as const)),
	},
	report,
	samples,
	idle,
	turnStats,
};
writeFileSync(join(outDir, `${label}.json`), `${JSON.stringify(result, null, 1)}\n`);
if (!keep) rmSync(root, { recursive: true, force: true });
const { samples: _samples, turnStats: _turnStats, idle: _idle, report: _report, suspiciousSample: _sample, ...headline } = result;
console.log(JSON.stringify({ ...headline, transcript: (report as { tuiTranscript?: unknown }).tuiTranscript, cards: (report as { tuiRenderCache?: { finishedCards?: number; resultBytes?: number } }).tuiRenderCache }));
process.exit(failure ? 1 : 0);

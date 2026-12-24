// usage: bun pair.ts <label> <cli.js> <plugin entry> <turns> <out dir> : one RPC session on a local fake model, the same scripted turns every time
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [label, cli, plugin, turnsArg, out] = process.argv.slice(2);
const turns = Number(turnsArg);
const dir = join(out, label);
for (const d of ["agent", "sessions", "work", "tmp"]) mkdirSync(join(dir, d), { recursive: true });
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const plain = (s: string) => s.replaceAll(dir, "<RUN>").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>").replace(/\d{4}-\d{2}-\d{2}T\d{2}[:-]\d{2}[:-]\d{2}([.-]\d+)?Z/g, "<TS>").replace(/127\.0\.0\.1:\d+/g, "<HOST>");
writeFileSync(join(dir, "work", "big.txt"), "a line of fixture text with some words to read, 0123456789\n".repeat(1500));
const words = "alpha bravo canyon delta ember fjord garnet harbor island jungle kettle lantern meadow nectar orchard pebble quartz ripple summit timber".split(" ");
const text = (seed: number, n: number) => { let s = seed * 7919 + 1; return Array.from({ length: n }, () => words[(s = (s * 48271) % 2147483647) % words.length]).join(" "); };
const requests: string[] = [];
let served = 0;
const finals = new Set<number>();
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(req) {
	const body: any = await req.json().catch(() => ({}));
	const messages: any[] = body.messages ?? [];
	const textOf = (m: any) => typeof m.content === "string" ? m.content : (m.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
	let at = -1, turn = 0;
	for (let i = messages.length - 1; i >= 0 && at < 0; i--) { const hit = messages[i].role === "user" ? [...textOf(messages[i]).matchAll(/PAIR turn=(\d+)/g)].at(-1) : undefined; if (hit) { at = i; turn = Number(hit[1]); } }
	const main = at >= 0 && (body.tools?.length ?? 0) >= 6;
	if (main) requests.push(sha(plain(JSON.stringify(messages))));
	const done = messages.slice(at + 1).filter((m) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((b: any) => b.type === "tool_use")).length;
	const id = ++served;
	const names = new Set((body.tools ?? []).map((t: any) => t.name));
	const script = [
		{ name: "read", input: () => { const p = body.tools.find((t: any) => t.name === "read").input_schema.properties; return { [["file_path", "path", "filePath"].find((k) => p[k]) ?? "path"]: join(dir, "work", "big.txt") }; } },
		{ name: "eval", input: () => ({ language: "js", summary: "pair cell", code: "print('turn " + turn + " ' + 'y'.repeat(20000))" }) },
	].filter((s) => names.has(s.name));
	const call = main && done < script.length ? script[done] : undefined;
	if (main && !call) finals.add(turn);
	const events: any[] = [{ type: "message_start", message: { id: "msg_" + id, type: "message", role: "assistant", model: "fake-1", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: Math.ceil(JSON.stringify(messages).length / 4), output_tokens: 1 } } }];
	if (call) events.push({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_" + turn + "_" + done, name: call.name, input: {} } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input()) } });
	else { events.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }); const t = main ? "Answer " + turn + ". " + text(turn, 500) : "ok"; for (let i = 0; i < t.length; i += 80) events.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t.slice(i, i + 80) } }); }
	events.push({ type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } }, { type: "message_stop" });
	return new Response(events.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
} });
writeFileSync(join(dir, "agent", "models.json"), JSON.stringify({ providers: { fake: { baseUrl: "http://127.0.0.1:" + server.port, api: "anthropic-messages", apiKey: "fake", models: [{ id: "fake-1", name: "Fake", reasoning: false, input: ["text"], contextWindow: 1000000, maxTokens: 32000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
writeFileSync(join(dir, "agent", "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-1" }));
mkdirSync(join(dir, ".omo"), { recursive: true });
writeFileSync(join(dir, ".omo", "omo.jsonc"), JSON.stringify({ telemetry: { enabled: false }, memory: { reflection: { enabled: false } } }));
const env = { HOME: dir, TMPDIR: join(dir, "tmp"), PATH: process.env.PATH!, TERM: "dumb", LANG: "en_US.UTF-8", PI_OFFLINE: "1", PI_TELEMETRY: "0", DO_NOT_TRACK: "1", SENPI_CODING_AGENT_DIR: join(dir, "agent"), OMO_CODING_AGENT_DIR: join(dir, "agent"), PAIR_DIR: dir };
const child = Bun.spawn([...(cli.endsWith(".js") ? [process.execPath] : []), cli, "--mode", "rpc", "--session-dir", join(dir, "sessions"), "--model", "fake/fake-1", "--permission-preset", "full-access", "--no-ask-user", "-e", plugin, "-e", join(import.meta.dir, "probe.ts")], { cwd: join(dir, "work"), env, stdin: "pipe", stdout: "pipe", stderr: Bun.file(join(dir, "err.txt")) });
const listeners = new Set<(m: any) => void>();
const bad: string[] = [];
let current = 0;
(async () => { let buf = ""; const dec = new TextDecoder(); for await (const c of child.stdout) { buf += dec.decode(c, { stream: true }); for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let m: any; try { m = JSON.parse(line); } catch { continue; } if (m.type === "message_end" && m.message?.role === "assistant" && ["error", "aborted"].includes(m.message.stopReason)) bad.push(current + ":" + m.message.stopReason + ":" + String(m.message.errorMessage).slice(0, 100)); if (m.type === "tool_execution_end" && m.isError) bad.push(current + ":tool:" + m.toolName); for (const l of [...listeners]) l(m); } } })();
const until = (what: string, pred: (m: any) => boolean) => new Promise<any>((ok, fail) => { const timer = setTimeout(() => { listeners.delete(on); fail(new Error("timeout: " + what)); }, 180_000); const on = (m: any) => { if (!pred(m)) return; clearTimeout(timer); listeners.delete(on); ok(m); }; listeners.add(on); child.exited.then((code) => { clearTimeout(timer); fail(new Error("the session exited (" + code + ") during " + what)); }); });
let seq = 0;
const ask = (type: string, extra = {}) => { const id = "r" + ++seq; const answer = until(type, (m) => m.type === "response" && m.id === id); child.stdin.write(JSON.stringify({ id, type, ...extra }) + "\n"); child.stdin.flush(); return answer; };
const sample = async (turn: number) => { writeFileSync(join(dir, "request.tmp"), String(turn)); renameSync(join(dir, "request.tmp"), join(dir, "request")); const end = Date.now() + 60_000; while (existsSync(join(dir, "request"))) { if (Date.now() > end) throw new Error("the probe did not answer at turn " + turn); await Bun.sleep(25); } };
let failure: string | undefined;
const turnMs: number[] = [];
try {
	const state = await ask("get_state");
	if (state.success === false) throw new Error(state.error);
	await Bun.sleep(3000);
	await sample(0);
	for (current = 1; current <= turns; current++) {
		const idle = until("turn " + current, (m) => m.type === "agent_idle" && finals.has(current));
		const started = performance.now();
		const r = await ask("prompt", { message: "PAIR turn=" + current });
		if (r.success === false) throw new Error(r.error);
		await idle;
		turnMs.push(performance.now() - started);
		await Bun.sleep(300);
		await sample(current);
	}
} catch (e) { failure = String(e); }
child.kill();
await child.exited;
server.stop(true);
const samples = existsSync(join(dir, "probe.jsonl")) ? readFileSync(join(dir, "probe.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const kept: string[] = [];
const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".jsonl")) for (const line of readFileSync(p, "utf8").split("\n")) { if (!line) continue; const entry = JSON.parse(line); if (entry.type === "message") kept.push(sha(plain(JSON.stringify(entry.message, (k, v) => /^(timestamp|timing|.*DurationMs|durationMs|generationMs|startedAt|endedAt)$/.test(k) ? undefined : v)))); } } };
walk(join(dir, "sessions"));
const pick = (t: number) => { const s = samples.find((x) => x.turn === t); return s && Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Math.round((v as number) * 10) / 10])); };
const sorted = [...turnMs].sort((a, b) => a - b);
const result = { label, turns: turnMs.length, failure, bad, requests: requests.length, requestsSha: sha(requests.join()), messages: kept.length, messagesSha: sha(kept.join()), gapsOver100ms: samples.reduce((a, s) => a + s.gaps, 0), longestGapMs: Math.max(0, ...samples.map((s) => s.longest)), medianTurnMs: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0), t0: pick(0), t1: pick(1), last: pick(turns), stderr: failure ? readFileSync(join(dir, "err.txt"), "utf8").slice(-1500) : undefined };
writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 1));
console.log("PAIR_RESULT " + JSON.stringify(result));
process.exit(failure ? 1 : 0);

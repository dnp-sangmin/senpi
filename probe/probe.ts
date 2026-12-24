// Loaded with -e into the measured process. On request: full collection, live heap, allocator numbers. Always: event-loop gaps.
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { heapStats } from "bun:jsc";
import { dlopen } from "bun:ffi";
const dir = process.env.PAIR_DIR!;
const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", { dup: { args: ["i32"], returns: "i32" }, dup2: { args: ["i32", "i32"], returns: "i32" } });
function mimalloc() {
	const file = dir + "/mimalloc.txt";
	const out = openSync(file, "w");
	const saved = libc.symbols.dup(2);
	libc.symbols.dup2(out, 2);
	try { (Bun as any).unsafe.mimallocDump(); } finally { libc.symbols.dup2(saved, 2); closeSync(saved); closeSync(out); }
	const text = readFileSync(file, "utf8");
	const current = (name: string) => Number(new RegExp("^\\s*" + name + "\\s+\\d+\\s+\\d+\\s+(\\d+)\\s*$", "m").exec(text)?.[1] ?? Number.NaN) / 1048576;
	return { allocated: current("allocated"), committed: current("committed") };
}
export default function probe() {
	const g = globalThis as any;
	if (g.__pairProbe) return;
	g.__pairProbe = true;
	let last = performance.now();
	let gaps = 0;
	let longest = 0;
	const lag = setInterval(() => { const now = performance.now(); const late = now - last - 20; last = now; if (late > 100) gaps++; if (late > longest) longest = late; }, 20);
	lag.unref();
	const poll = setInterval(() => {
		if (!existsSync(dir + "/request")) return;
		const turn = Number(readFileSync(dir + "/request", "utf8"));
		if (!Number.isFinite(turn)) return;
		const seen = { gaps, longest: Math.round(longest) };
		Bun.gc(true);
		const s = heapStats();
		appendFileSync(dir + "/probe.jsonl", JSON.stringify({ turn, ...seen, live: s.heapSize / 1048576, extra: s.extraMemorySize / 1048576, objects: s.objectCount, ...mimalloc(), rss: process.memoryUsage.rss() / 1048576, cpu: (process.cpuUsage().user + process.cpuUsage().system) / 1e6 }) + "\n");
		last = performance.now(); gaps = 0; longest = 0;
		unlinkSync(dir + "/request");
	}, 50);
	poll.unref();
}

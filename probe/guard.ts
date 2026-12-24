
import { heapStats } from "bun:jsc";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { applyMcpOutputGuard } = await import(process.argv[2] + "/packages/coding-agent/src/core/extensions/builtin/mcp/guard/output-guard.ts");
const mode = process.argv[3], N = Number(process.argv[4] ?? 200);
const mb = (n: number) => +(n / 1048576).toFixed(1);
const dir = mkdtempSync(join(tmpdir(), "guard-"));
const make = (k: number) => Array.from({ length: 3000 }, (_, i) => "row " + k + " " + i + " " + Math.random().toString(36).repeat(4)).join("\n");
Bun.gc(true); await Bun.sleep(300);
const base = heapStats(); let peak = 0;
for (let k = 0; k < N; k++) { const text = make(k); if (mode === "guard") await applyMcpOutputGuard([{ type: "text", text }], { agentDir: dir, server: "bench" }); else await Bun.sleep(0); peak = Math.max(peak, process.memoryUsage().rss); }
const pre = heapStats();
Bun.gc(true); await Bun.sleep(500); Bun.gc(true);
const st = heapStats();
console.log(JSON.stringify({ mode, N, keptMB: mb(st.heapSize - base.heapSize), blankMB: mb(st.heapCapacity - st.heapSize), preGcHeapMB: mb(pre.heapSize), preGcCapacityMB: mb(pre.heapCapacity), rssPeak: mb(peak), rssEnd: mb(process.memoryUsage().rss) }));
rmSync(dir, { recursive: true, force: true });

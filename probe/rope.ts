
import { heapStats } from "bun:jsc";
const mode = process.argv[2];
const N = Number(process.argv[3] ?? 150);
const mb = (n: number) => +(n / 1048576).toFixed(1);
const parseSlow = (s: string) => { const rows: string[][] = []; let r: string[] = [], f = "", q = false; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ",") { r.push(f); f = ""; } else if (c === "\n") { r.push(f); rows.push(r); r = []; f = ""; } else if (c !== "\r") f += c; } if (f || r.length) { r.push(f); rows.push(r); } return rows; };
const parseSlice = (s: string) => s.split("\n").map((l) => l.split(","));
const csv = (k: number) => Array.from({ length: 100 }, (_, i) => Array.from({ length: 15 }, (_, c) => c === 6 ? ("감사합니다 확인 " + k + " " + i + " ").repeat(25) : "field" + c + "-" + k + "-" + i + "-" + "x".repeat(20)).join(",")).join("\n");
const store = new Map<string, object>();
let peak = 0;
Bun.gc(true); await Bun.sleep(300);
const base = heapStats().heapSize, rss0 = process.memoryUsage().rss;
let bytes = 0;
for (let k = 0; k < N; k++) {
  const text = csv(k); bytes += text.length;
  const rows = mode === "slice" ? parseSlice(text) : parseSlow(text);
  if (mode !== "drop") for (const r of rows) store.set(r[4] + ":" + r[0], { ts: r[0], u: r[1], un: r[2], rn: r[3], link: r[8], bot: r[10], a: r[6].includes("감사") });
  peak = Math.max(peak, process.memoryUsage().rss);
  await Bun.sleep(1);
}
const before = heapStats().heapSize;
Bun.gc(true); await Bun.sleep(500); Bun.gc(true);
const st = heapStats();
console.log(JSON.stringify({ mode, N, inputMChars: mb(bytes), baseMB: mb(base), beforeGcMB: mb(before), afterGcMB: mb(st.heapSize), keptMB: mb(st.heapSize - base), rows: store.size, rssStart: mb(rss0), rssPeak: mb(peak), rssEnd: mb(process.memoryUsage().rss), strings: st.objectTypeCounts.string }));

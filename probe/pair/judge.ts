import { readFileSync } from "node:fs";
const out = process.argv[2], order = process.argv.slice(3);
const r = Object.fromEntries(order.map((n) => [n, JSON.parse(readFileSync(out + "/" + n + ".json", "utf8"))]));
let bad = 0;
for (const n of order) {
  const x = r[n];
  const ok = !x.failure && x.turnsEnded === x.turns && x.toolOutcomes["apply_patch:ok"] === x.turns * 6 && Object.keys(x.toolOutcomes).length === 1 && x.addedFiles === x.turns * 6;
  if (!ok) bad++;
  console.log("RUN " + JSON.stringify({ n, ok, failure: x.failure, turnsEnded: x.turnsEnded, tools: x.toolOutcomes, addedFiles: x.addedFiles, cpuMs: x.cpuMs, longestStallMs: x.longestStallMs, stallsOver100Ms: x.stallsOver100Ms, footprint: x.footprintMb, heap: x.jscHeapMb, suspicious: x.suspiciousLines }));
}
const same = (a: string, b: string) => ({ requests: r[a].shaRequests === r[b].shaRequests, session: r[a].shaSession === r[b].shaSession, screen: r[a].shaScreen === r[b].shaScreen, heapDiffMb: +(r[b].jscHeapMb.last - r[a].jscHeapMb.last).toFixed(1), footprintDiffMb: +(r[b].footprintMb.afterIdle - r[a].footprintMb.afterIdle).toFixed(1) });
console.log("SAME_BUILD " + JSON.stringify(same("oldA", "oldB")));
const c = same("oldA", "new");
console.log("OLD_NEW " + JSON.stringify(c));
if (bad) process.exit(1);

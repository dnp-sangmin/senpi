// prints every value for the two unchanged runs and the changed one
import { readFileSync } from "node:fs";
const [out] = process.argv.slice(2);
const r = Object.fromEntries(["oldA", "oldB", "new"].map((n) => [n, JSON.parse(readFileSync(out + "/" + n + "/result.json", "utf8"))]));
const row = (name: string, f: (x: any) => any) => console.log("JUDGE " + name.padEnd(22) + ["oldA", "oldB", "new"].map((n) => n + "=" + f(r[n])).join("  "));
for (const at of ["t0", "t1", "last"]) for (const k of ["allocated", "committed", "live", "extra", "rss", "cpu"]) row(at + "." + k, (x) => x[at]?.[k]);
for (const k of ["turns", "requests", "requestsSha", "messages", "messagesSha", "gapsOver100ms", "longestGapMs", "medianTurnMs"]) row(k, (x) => x[k]);
row("bad", (x) => x.bad.length + (x.failure ? " FAILED " + x.failure : ""));
const same = r.oldA.requestsSha === r.new.requestsSha && r.oldA.messagesSha === r.new.messagesSha;
console.log("JUDGE same-result " + same + "  control-same " + (r.oldA.requestsSha === r.oldB.requestsSha && r.oldA.messagesSha === r.oldB.messagesSha));

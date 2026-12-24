
const [a, b] = await Promise.all(process.argv.slice(2, 4).map((r) => import(r + "/packages/coding-agent/src/core/extensions/builtin/mcp/guard/output-guard.ts")));
import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "gp-"));
let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
let cases = 0, spilled = 0; const differ: number[] = [];
for (let i = 0; i < 3000; i++) {
  const lines = Array.from({ length: rnd(140) }, () => rnd(4) === 0 ? "" : (rnd(2) ? "한글 " : "x").repeat(rnd(40)));
  const text = (rnd(3) === 0 ? "\n" : "") + lines.join("\n") + (rnd(3) === 0 ? "\n" : "");
  const outputGuard = { maxBytes: 1 + rnd(4000), maxLines: 1 + rnd(200) };
  const kind = rnd(3);
  const content: any = kind === 0 ? [{ type: "text", text }] : kind === 1 ? [{ type: "resource", resource: { uri: "u", mimeType: "text/plain", text } }] : [{ type: "text", text }, { type: "text", text: "tail" }];
  const out = await Promise.all([a, b].map(async (m) => JSON.stringify(await m.applyMcpOutputGuard(content, { agentDir: dir, server: "s", outputGuard })).replace(/s-\d+-\d+-\d+\./, "s-ID.")));
  cases++; if (out[0].includes("exceeded outputGuard")) spilled++; if (out[0] !== out[1]) differ.push(i);
}
console.log("GUARD_PARITY " + JSON.stringify({ cases, spilled, differ }));


import { readFileSync } from "node:fs";
const root = process.argv[2];
const asked: string[] = [];
const prompts: string[] = [];
for (const f of new Bun.Glob("q*/a/sessions/**/*.jsonl").scanSync({ cwd: root, dot: true, absolute: true }))
	for (const line of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
		const m = JSON.parse(line).message;
		if (m?.role === "user") prompts.push((typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text ?? "").join("")).slice(0, 60));
		if (m?.role === "assistant") for (const b of m.content) if (b.type === "toolCall") asked.push(/Add File: added\/(\S+)/.exec(b.arguments.input)?.[1] ?? "?");
	}
const disk = [...new Bun.Glob("q*/p/added/*").scanSync({ cwd: root })].map((p) => p.split("/").at(-1)!);
const unique = new Set(asked);
console.log("NAMES " + JSON.stringify({ calls: asked.length, uniqueNames: unique.size, onDisk: disk.length, lost: [...unique].filter((n) => !disk.includes(n)), order: asked, prompts }));

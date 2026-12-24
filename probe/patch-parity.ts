const [oldRoot, newRoot] = process.argv.slice(2);
const at = "/packages/coding-agent/src/core/extensions/builtin/gpt-apply-patch/index.ts";
const [before, after] = await Promise.all([oldRoot, newRoot].map(async (root) => (await import(root + at)).createApplyPatchTool()));
const theme = { fg: (name: string, t: string) => `<${name}>${t}`, bg: (name: string, t: string) => `[${name}]${t}`, bold: (t: string) => `*${t}*`, inverse: (t: string) => t };
const add = (name: string, lines: number) => `*** Add File: ${name}\n${Array.from({ length: lines }, (_, i) => `+line ${i} of ${name} with some text`).join("\n")}\n`;
const inputs: Record<string, string> = {
	empty: "",
	junk: "not a patch\n",
	unfinished: "*** Begin Patch\n*** Update File: a.txt\n@@\n-x",
	one: `*** Begin Patch\n${add("a.txt", 3)}*** End Patch`,
	many: `*** Begin Patch\n${add("a.txt", 3)}*** Delete File: b.txt\n*** Update File: c.txt\n*** Move to: d/한글.txt\n@@\n-x\n+y\n*** End Patch`,
	crlf: `*** Begin Patch\r\n*** Update File: w.txt\r\n@@\r\n-x\r\n+y\r\n*** End Patch`,
	heredoc: `cat <<'EOF'\n*** Begin Patch\n${add("h.txt", 2)}*** End Patch\nEOF`,
	absolute: `*** Begin Patch\n${add("/work/src/abs.txt", 2)}*** End Patch`,
	big20KB: `*** Begin Patch\n${add("big.txt", 560)}*** End Patch`,
};
let cases = 0;
const differ: string[] = [];
for (const [name, input] of Object.entries(inputs))
	for (const args of [{ input }, input])
		for (const executionStarted of [false, true])
			for (const argsComplete of [false, true])
				for (const width of [40, 120]) {
					const render = (tool: typeof before) => {
						const state = {};
						const context = { args, toolCallId: `parity-${name}`, invalidate() {}, lastComponent: undefined, state, cwd: "/work", executionStarted, argsComplete, isPartial: true, expanded: false, showImages: false, isError: false };
						return [1, 2].map(() => tool.renderCall(args, theme, context).render(width).join("\n")).join("\n==\n");
					};
					cases++;
					if (render(before) !== render(after)) differ.push(`${name}/${typeof args}/${executionStarted}/${argsComplete}/${width}`);
				}
const cost = (tool: typeof before, fresh: boolean) => {
	const args = { input: inputs.big20KB };
	const samples: number[] = [];
	for (let i = 0; i < 400; i++) {
		const context = { args, toolCallId: fresh ? `cost-${i}` : "cost", invalidate() {}, lastComponent: undefined, state: {}, cwd: "/work", executionStarted: true, argsComplete: true, isPartial: false, expanded: false, showImages: false, isError: false };
		const start = Bun.nanoseconds();
		tool.renderCall(args, theme, context);
		samples.push((Bun.nanoseconds() - start) / 1000);
	}
	return +samples.sort((a, b) => a - b)[200].toFixed(1);
};
console.log(JSON.stringify({ cases, differ, medianMicros20KB: { oldFirst: cost(before, true), oldAgain: cost(before, false), newFirst: cost(after, true), newAgain: cost(after, false) } }));

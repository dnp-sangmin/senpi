import { afterEach, describe, expect, it } from "vitest";
import { HeldSessionLines } from "../../src/core/session-held-lines.ts";
import type { FileEntry } from "../../src/core/session-manager.ts";

const line = (id: string, data = "{}") =>
	JSON.parse(
		`{"type":"custom","id":"${id}","parentId":null,"timestamp":"t","customType":"c","data":${data}}`,
	) as FileEntry;
const LENGTH = 100;
const length = () => LENGTH;

describe("HeldSessionLines", () => {
	let held: HeldSessionLines;

	afterEach(() => {
		held.release();
	});

	it("holds the lines that fit and leaves the others to the file", () => {
		held = new HeldSessionLines(2 * LENGTH);
		held.take("first", [0, 1, 2]);
		held.hold("first", new Map([0, 1, 2].map((index) => [index, line(`e${index}`)])), length);

		expect([...held.take("first", [0, 1, 2]).keys()]).toEqual([0, 1]);
	});

	it("does not hold what a read overtaken by another state brings", () => {
		held = new HeldSessionLines();
		held.take("first", [0]);
		held.take("second", [0]);
		held.hold("first", new Map([[0, line("old")]]), length);

		expect(held.take("second", [0]).size).toBe(0);
		expect(held.take("first", [0]).size).toBe(0);
	});

	it("does not hold what a read released meanwhile brings", () => {
		held = new HeldSessionLines();
		held.take("first", [0]);
		held.release();
		held.hold("first", new Map([[0, line("e0")]]), length);

		expect(held.take("first", [0]).size).toBe(0);
	});

	it("copies every nested value and keeps a data property named __proto__", () => {
		held = new HeldSessionLines();
		const read = line("e0", '{"__proto__":{"kept":[1,{"deep":true}]},"none":null}');
		held.take("first", [0]);
		held.hold("first", new Map([[0, read]]), length);

		const [first, second] = [held.take("first", [0]).get(0), held.take("first", [0]).get(0)];
		expect(JSON.stringify(first)).toBe(JSON.stringify(read));
		const nested = (entry: FileEntry | undefined) =>
			Object.getOwnPropertyDescriptor((entry as { data?: object } | undefined)?.data ?? {}, "__proto__")?.value.kept;
		expect(nested(first)).toEqual([1, { deep: true }]);
		expect(nested(first)).not.toBe(nested(read));
		expect(nested(first)[1]).not.toBe(nested(second)[1]);
	});
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { type SessionEntry, SessionManager, SessionTranscriptUnreadableError } from "../../src/core/session-manager.ts";
import { SessionPageReader } from "../../src/core/session-page-reader.ts";
import { assistantMsg, userMsg } from "../utilities.ts";
import { ESCAPED_TURNS, escaped, writeEscapedSession } from "./3968-fixtures.ts";

// Reads that follow each other at one state of the session and its file parse its lines once. Every other read answers
// from the file as it is now.
const ALL_BODIES = Array.from({ length: ESCAPED_TURNS }, (_, turn) => escaped(turn));

function bodyOf(entry: SessionEntry): string {
	if (entry.type !== "message" || entry.message.role !== "toolResult") return "";
	const part = entry.message.content[0];
	return part?.type === "text" ? part.text : "";
}

/** Another process changes the body of turn 7 to upper case, without changing the file's size. */
function changeBodyInAnotherProcess(file: string, how: "in place" | "by replacing the file"): void {
	const script = `
		const fs = require("node:fs");
		const [file, how] = process.argv.slice(1);
		const bytes = fs.readFileSync(file);
		const at = bytes.indexOf('"text":"7\\\\tconst label');
		if (at < 0) process.exit(3);
		const changed = Buffer.from('"text":"7\\\\tCONST LABEL');
		if (how === "in place") {
			const handle = fs.openSync(file, "r+");
			fs.writeSync(handle, changed, 0, changed.length, at);
			fs.closeSync(handle);
		} else {
			changed.copy(bytes, at);
			fs.writeFileSync(file + ".next", bytes);
			fs.renameSync(file + ".next", file);
		}`;
	const { status, stderr } = spawnSync(process.execPath, ["-e", script, file, how], { encoding: "utf8" });
	expect(stderr).toBe("");
	expect(status).toBe(0);
}

describe("reads of an unchanged session reuse its parsed lines", () => {
	let dir: string;
	let file: string;
	let manager: SessionManager;
	let reads: MockInstance<SessionPageReader["readLines"]>;

	async function linesParsedBy(read: () => Promise<unknown>): Promise<number> {
		reads.mockClear();
		await read();
		return reads.mock.calls.reduce((lines, [asked]) => lines + asked.length, 0);
	}

	async function expectAnswersAsReopened(): Promise<void> {
		const reopened = SessionManager.open(file);
		try {
			expect(await manager.buildSessionContext()).toEqual(await reopened.buildSessionContext());
			expect((await manager.getEntries()).map((entry) => entry.id)).toEqual(
				(await reopened.getEntries()).map((entry) => entry.id),
			);
		} finally {
			reopened.dispose();
		}
	}

	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "held-lines-")));
		file = writeEscapedSession(dir);
		manager = SessionManager.open(file);
		reads = vi.spyOn(SessionPageReader.prototype, "readLines");
	});

	afterEach(() => {
		vi.useRealTimers();
		manager.dispose();
		vi.restoreAllMocks();
		rmSync(dir, { recursive: true, force: true });
	});

	it("parses each line once for reads that follow each other", async () => {
		expect(await linesParsedBy(() => manager.getBranch())).toBe(ESCAPED_TURNS);

		expect(await linesParsedBy(() => manager.getBranch())).toBe(0);
		expect(await linesParsedBy(() => manager.buildSessionContext())).toBe(0);
		expect((await manager.getEntries()).map(bodyOf)).toEqual(ALL_BODIES);
	});

	it("gives every read entries of its own", async () => {
		for (let read = 0; read < 3; read++) {
			const branch = await manager.getBranch();
			expect(branch.map(bodyOf)).toEqual(ALL_BODIES);
			for (const entry of branch) {
				if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
				entry.message.content = [{ type: "text", text: "changed by its reader" }];
				entry.message.toolName = "changed by its reader";
			}
		}
	});

	it.each(["in place", "by replacing the file"] as const)("answers a body another process changed %s", async (how) => {
		expect(bodyOf((await manager.getBranch())[7]!)).toBe(escaped(7));

		changeBodyInAnotherProcess(file, how);

		const branch = await manager.getBranch();
		expect(bodyOf(branch[7]!)).toBe(escaped(7).replace("const label", "CONST LABEL"));
		expect(bodyOf(branch[8]!)).toBe(escaped(8));
	});

	it("answers a body another process changed while the read before it ran", async () => {
		const readLines = SessionPageReader.prototype.readLines;
		reads.mockRestore();
		vi.spyOn(SessionPageReader.prototype, "readLines").mockImplementationOnce(async function (
			this: SessionPageReader,
			lines,
		) {
			const parsed = await readLines.call(this, lines);
			changeBodyInAnotherProcess(file, "in place");
			return parsed;
		});
		expect(bodyOf((await manager.getBranch())[7]!)).toBe(escaped(7));

		expect(bodyOf((await manager.getBranch())[7]!)).toBe(escaped(7).replace("const label", "CONST LABEL"));
	});

	it("parses the lines again once the session itself changed", async () => {
		const ids = (await manager.getBranch()).map((entry) => entry.id);

		manager.branch(ids[9]!);

		expect(await linesParsedBy(() => manager.getBranch())).toBe(10);
	});

	it("rejects a read of a body the file lost after an earlier read", async () => {
		await manager.getBranch();

		truncateSync(file, 4096);

		await expect(manager.getBranch()).rejects.toBeInstanceOf(SessionTranscriptUnreadableError);
	});

	it("answers as a reopened session after an append and a compaction", async () => {
		const ids = (await manager.getBranch()).map((entry) => entry.id);

		manager.appendMessage(userMsg("one more question"));
		manager.appendMessage(assistantMsg("one more answer"));
		await expectAnswersAsReopened();

		manager.appendCompaction("what happened so far", ids[40]!, 1000);
		await expectAnswersAsReopened();
		manager.appendMessage(userMsg("after the compaction"));
		await expectAnswersAsReopened();
	});

	it("follows a move to another branch, a rollback and the way back", async () => {
		const ids = (await manager.getBranch()).map((entry) => entry.id);

		manager.branch(ids[9]!);
		expect((await manager.getBranch()).map(bodyOf)).toEqual(ALL_BODIES.slice(0, 10));
		manager.resetLeaf();
		expect(await manager.getBranch()).toEqual([]);
		manager.branch(ids[4]!);
		manager.appendMessage(userMsg("another way"));
		expect((await manager.getBranch()).slice(0, 5).map(bodyOf)).toEqual(ALL_BODIES.slice(0, 5));
		await expectAnswersAsReopened();
		manager.branch(ids.at(-1)!);
		expect((await manager.getBranch()).map(bodyOf)).toEqual(ALL_BODIES);
	});

	it("answers each of two overlapping reads as of its own call", async () => {
		const before = manager.getBranch();
		const answer = manager.appendMessage(assistantMsg("in between"));
		const after = manager.getBranch();

		expect((await before).map(bodyOf)).toEqual(ALL_BODIES);
		expect((await after).at(-1)?.id).toBe(answer);
		await expectAnswersAsReopened();
	});

	it.each([
		["some time passes without a read", () => void vi.runOnlyPendingTimers()],
		["the session settles idle", () => manager.dropMaterializedCaches()],
		["the session is disposed", () => manager.dispose()],
	])("lets go of the lines when %s", async (_when, letGo) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await manager.getBranch();

		letGo();

		expect(await linesParsedBy(() => manager.getBranch())).toBe(ESCAPED_TURNS);
	});

	it("holds nothing for a stream of entries", async () => {
		for await (const entry of manager.entries()) expect(bodyOf(entry)).not.toBe("");

		expect(await linesParsedBy(() => manager.getBranch())).toBe(ESCAPED_TURNS);
	});
});

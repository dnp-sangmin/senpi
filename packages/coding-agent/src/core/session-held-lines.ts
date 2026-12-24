/**
 * The parsed lines of an opened session file, held for the reads that follow. One model request makes many whole-branch
 * reads of a session that did not change in between, and each of them read and parsed the same lines again.
 *
 * A held line answers only at the stamp it was read at: the session's revision and the file's identity, size and times.
 * It is private: a read gets a copy that shares nothing but the strings, so it stays the reader's own.
 */
import type { FileEntry } from "./session-manager.ts";

/** Longer than the reads around one request are apart, short enough that a waiting session holds nothing. */
const HOLD_MS = 2000;
/** By the lines' length in the file. The lines of a larger read that do not fit are parsed each time, as before. */
const HOLD_BYTES = 32 * 1024 * 1024;

/** `value` is parsed JSON. The spread keeps an own `__proto__` property, which an assignment to `{}` would lose. */
function ownCopy<T>(value: T): T {
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) return value.map((item) => ownCopy(item)) as T;
	const copy = { ...value };
	for (const [key, item] of Object.entries(copy)) {
		if (typeof item === "object" && item !== null) Reflect.set(copy, key, ownCopy(item));
	}
	return copy;
}

export class HeldSessionLines {
	private readonly maxBytes: number;
	private readonly lines = new Map<number, FileEntry>();
	private bytes = 0;
	private stamp: string | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(maxBytes = HOLD_BYTES) {
		this.maxBytes = maxBytes;
	}

	/** Copies of the wanted lines held at `stamp`. A new stamp lets go of everything held at the one before. */
	take(stamp: string, wanted: Iterable<number>): Map<number, FileEntry> {
		if (stamp !== this.stamp) {
			this.release();
			this.stamp = stamp;
		}
		this.releaseLater();
		const taken = new Map<number, FileEntry>();
		for (const index of wanted) {
			const line = this.lines.get(index);
			if (line !== undefined) taken.set(index, ownCopy(line));
		}
		return taken;
	}

	/** Holds copies of the lines a read took from the file, unless another stamp or a release overtook that read. */
	hold(stamp: string, read: ReadonlyMap<number, FileEntry>, lengthOf: (index: number) => number): void {
		if (stamp !== this.stamp) return;
		for (const [index, entry] of read) {
			const length = lengthOf(index);
			if (this.lines.has(index) || this.bytes + length > this.maxBytes) continue;
			this.lines.set(index, ownCopy(entry));
			this.bytes += length;
		}
		this.releaseLater();
	}

	release(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.stamp = undefined;
		this.lines.clear();
		this.bytes = 0;
	}

	private releaseLater(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.release(), HOLD_MS);
		this.timer.unref();
	}
}

import { writeFileSync } from "node:fs";

const { SessionManager } = await import(process.env.EARLY_SM);
const out = `${process.env.EARLY_OUT}.${process.pid}.json`;
const sites = new Map();
const methods = ["getBranch", "getFullBranch", "getEntries", "getEntry", "buildSessionProjection", "buildContextEntries", "_openReader"];

for (const name of methods) {
	const original = SessionManager.prototype[name];
	if (typeof original !== "function") throw new Error(`no ${name} on SessionManager`);
	SessionManager.prototype[name] = function countedRead(...args) {
		const frames = new Error().stack
			.split("\n")
			.slice(2, 14)
			.map((line) => line.trim().replace(/^at /, "").replace(/\/[^ ()]*\/src\//, ""));
		const key = `${name} | ${frames.join(" < ")}`;
		const site = sites.get(key) ?? { method: name, calls: 0, entries: 0, frames };
		site.calls += 1;
		sites.set(key, site);
		const result = Reflect.apply(original, this, args);
		if (result instanceof Promise) {
			result.then(
				(value) => {
					site.entries += Array.isArray(value) ? value.length : value === undefined ? 0 : 1;
				},
				() => {},
			);
		}
		return result;
	};
}

const flush = () => writeFileSync(out, JSON.stringify([...sites.values()], null, 1));
flush();
setInterval(flush, 1000).unref();
process.on("exit", flush);

import { heapStats } from "bun:jsc";
import { resolve } from "node:path";
const live = () => { for (let i = 0; i < 3; i++) Bun.gc(true); return heapStats(); };
const dist = resolve("packages/coding-agent/dist/bundle");
await import(`${dist}/index.js`);
const before = live();
(await import(`${dist}/bun-runtime.js`)).registerBunRuntimeModules();
const after = live();
console.log("REGISTER_COST", process.argv[2], ((after.heapSize - before.heapSize) / 1048576).toFixed(2), "MB objects", after.objectCount - before.objectCount);

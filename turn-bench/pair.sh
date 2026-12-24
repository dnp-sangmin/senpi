#!/bin/bash
# usage: pair.sh KIND NUMBER   Runs one pair (wt/senpi-base and wt/senpi) at the same time and compares it.
set -u
cd "$(dirname "$0")/.." || exit 1
kind=$1; n=$2; root=$PWD; before=${kind}-b$n; after=${kind}-f$n
mkdir -p runs logs runtime/none/plugin/extensions
echo '// no plugin' > runtime/none/plugin/extensions/omo.js
options() {
  python3 -I - "$root" "$1" "$2" "$kind" <<'PY' > "runs/$1.opt.json"
import json, sys
root, name, checkout, kind = sys.argv[1:]
base = {"runtime": f"{root}/runtime/none", "rounds": 2, "filekb": 40, "idle": 20, "end_idle": 20, "report": False, "vmmap": False,
        "args": ["-e", f"{root}/turn-bench/lagprobe-ext.js"], "env": {"LAG_OUT": f"{root}/runs/{name}.lag.json"},
        "cmd": ["bun", f"{root}/wt/{checkout}/packages/coding-agent/src/cli.ts"]}
kinds = {"smoke": {"turns": 4, "gap": 2, "reopen_at": [2]},
         "long": {"turns": 61, "bigturns": 20, "smallkb": 1, "gap": 2, "reopen_at": [20]},
         "mixed": {"turns": 24, "gap": 12, "idle": 60, "rate": 100, "cancel_at": [3, 15], "resize_at": [5, 17], "reopen_at": [8], "context_window": 120000, "keep_session": True}}
kinds["reads"] = {"turns": 4, "gap": 4, "filekb": 200, "reopen_at": [0]}
row = {**base, **kinds[kind]}
if kind == "reads":
    source = f"{root}/wt/{checkout}/packages/coding-agent/src"
    row["cmd"] = ["bun", "--preload", f"{root}/turn-bench/early-trace.mjs", f"{source}/cli.ts"]
    row["env"].update({"EARLY_SM": f"{source}/core/session-manager.ts", "EARLY_OUT": f"{root}/runs/{name}.early"})
print(json.dumps(row))
PY
}
options "$before" senpi-base; options "$after" senpi
for name in "$before" "$after"; do python3 -I turn-bench/turnmem.py "runs/$name" "$(cat "runs/$name.opt.json")" > "logs/$name.out" 2>&1 & done
wait
for name in "$before" "$after"; do
  [ -f "runs/$name/row.json" ] || { echo "NO_ROW $name"; tail -c 3000 "logs/$name.out"; tail -c 1500 "runs/$name/tty.txt" 2>/dev/null; }
done
echo "PAIR_RESULT $kind $n"
python3 -I turn-bench/compare-runs.py "$before" "$after"
[ "$kind" = reads ] && python3 -I turn-bench/reads.py "$before" "$after"
exit 0

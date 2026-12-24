"""usage: reads.py RUN...   Whole-branch reads per caller, one table per process of a run (early-trace.mjs)."""
import glob, json, os, re, sys

RUNS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "runs")
WHOLE = ("getBranch", "getFullBranch", "getEntries", "buildSessionProjection", "buildContextEntries")
for name in sys.argv[1:]:
    for path in sorted(glob.glob(f"{RUNS}/{name}.early.*.json"), key=os.path.getmtime):
        sites = [s for s in json.load(open(path)) if s["method"] in WHOLE + ("getEntry",)]
        if not sites:
            continue
        print(f"READS {name} {os.path.basename(path)} whole={sum(s['calls'] for s in sites if s['method'] in WHOLE)} single={sum(s['calls'] for s in sites if s['method'] == 'getEntry')}")
        for s in sorted(sites, key=lambda s: -s["calls"]):
            frames = [re.sub(r"^.*?core/", "", f) for f in s["frames"] if "node:" not in f and "native" not in f][:2]
            print(f"  {s['calls']}x {s['method']} < {' < '.join(frames)}")

"""usage: compare-runs.py BEFORE_RUN AFTER_RUN [MORE_RUNS...]

Compares runs of the same turnmem.py script (run folders under runs/). The first run is the reference.
Prints one JSON row per other run: whether the model requests, the saved session, the text shown on
screen and the stop reasons are the same, and the ratios of CPU, footprint and event-loop stalls.
Screen text is compared as the set of answer words the fake model sent: the terminal repaints lines
and shows timers, so whole lines differ between any two runs.
"""
import json, os, re, statistics, sys
from dataclasses import dataclass
from typing import Any

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "runs/")
Request = tuple[str, list[str], str, str]


@dataclass
class Run:
    name: str
    row: dict[str, Any]
    requests: list[Request]
    digest: list[Any]
    lag: list[dict[str, int]]
    screen: set[str]


def load(name: str) -> Run:
    folder = ROOT + name
    log = [json.loads(line) for line in open(folder + "/model.log")]
    digest_path, lag_path = folder + "/session-digest.json", ROOT + name + ".lag.json"
    return Run(
        name=name,
        row=json.load(open(folder + "/row.json")),
        requests=[(r["kind"], r["mh"], r["th"], r["ph"]) for r in log if r["ev"] == "start" and r["kind"] != "aux"],
        digest=json.load(open(digest_path)) if os.path.exists(digest_path) else [],
        lag=json.load(open(lag_path)) if os.path.exists(lag_path) else [],
        screen=set(re.findall(r"w\d{6}|TURN-GO turn \d+", open(folder + "/tty.txt", errors="replace").read())),
    )


def first_difference(a: list[Any], b: list[Any]) -> int | None:
    for index, (x, y) in enumerate(zip(a, b)):
        if x != y:
            return index
    return None if len(a) == len(b) else min(len(a), len(b))


def slope(values: list[float]) -> float:
    if len(values) < 2:
        return 0.0
    xs = list(range(len(values)))
    mx, my = statistics.mean(xs), statistics.mean(values)
    return sum((x - mx) * (y - my) for x, y in zip(xs, values)) / sum((x - mx) ** 2 for x in xs)


def summary(run: Run) -> dict[str, Any]:
    turns: list[dict[str, float]] = run.row.get("per_turn", [])
    half = [t["after"] for t in turns[len(turns) // 2:]]
    end_idle: dict[str, float] = run.row.get("end_idle") or {}
    return {
        "turns": len(turns),
        "cpu_median_s": round(statistics.median(t["cpu"] for t in turns), 3) if turns else None,
        "cpu_total_s": round(sum(t["cpu"] for t in turns), 2),
        "after_last_mb": turns[-1]["after"] if turns else None,
        "after_mean_2nd_half_mb": round(statistics.mean(half), 1) if half else None,
        "slope_2nd_half_mb_per_turn": round(slope(half), 2),
        "peak_max_mb": max((t["peak"] for t in turns), default=None),
        "end_idle_mb": end_idle.get("fp"),
        "lifetime_max_mb": end_idle.get("max"),
        "lag_max_ms": max((r["maxLagMs"] for r in run.lag), default=None),
        "lag_over_100ms": sum(r["over100"] for r in run.lag) if run.lag else None,
        "stop_reasons": run.row.get("stop_reasons"),
        "error": run.row.get("error"),
        "tty_error_marks": run.row.get("tty_error_marks"),
        "stopped_by_memory_guard": run.row.get("stopped_by_memory_guard"),
        "load": [run.row.get("load_start"), run.row.get("load_end")],
        "pressure_seen": run.row.get("pressure_seen"),
    }


def ratio(after: float | None, before: float | None) -> float | None:
    return round(after / before, 3) if after and before else None


runs = [load(name) for name in sys.argv[1:]]
reference, reference_summary = runs[0], summary(runs[0])
print(json.dumps({"reference": reference.name, **reference_summary}))
for other in runs[1:]:
    other_summary = summary(other)
    at = first_difference(reference.requests, other.requests)
    detail = None
    if at is not None and at < min(len(reference.requests), len(other.requests)):
        a, b = reference.requests[at], other.requests[at]
        detail = {"request": at, "kind": [a[0], b[0]], "message": first_difference(a[1], b[1]), "messages": [len(a[1]), len(b[1])], "tools_equal": a[2] == b[2], "params_equal": a[3] == b[3]}
    print(json.dumps({
        "run": other.name,
        "requests": [len(reference.requests), len(other.requests)],
        "requests_equal": at is None,
        "first_request_difference": detail,
        "session_entries": [len(reference.digest), len(other.digest)],
        "session_equal": reference.digest == other.digest,
        "first_session_difference": first_difference(reference.digest, other.digest),
        "screen_words": [len(reference.screen), len(other.screen)],
        "screen_words_only_in_one": [len(reference.screen - other.screen), len(other.screen - reference.screen)],
        "stop_reasons_equal": reference_summary["stop_reasons"] == other_summary["stop_reasons"],
        "cpu_ratio": ratio(other_summary["cpu_total_s"], reference_summary["cpu_total_s"]),
        "end_idle_ratio": ratio(other_summary["end_idle_mb"], reference_summary["end_idle_mb"]),
        "peak_ratio": ratio(other_summary["peak_max_mb"], reference_summary["peak_max_mb"]),
        **other_summary,
    }))

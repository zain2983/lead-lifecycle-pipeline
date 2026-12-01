#!/usr/bin/env python3
"""Did versions 2 and 6 send the model the same request? Compares the Agent block's recorded input (model,
messages, schema, temperature; the key is redacted in both) from the saved run logs of the series, every run of
a case against version 2's first. No model, no Sim.
Usage, from the repo root: python3 docs/evidence/v6/compare-inputs.py
"""

import json
from pathlib import Path

LOGS = Path(__file__).resolve().parent / "logs"
EARLIER = Path(__file__).resolve().parents[1] / "phase-6" / "logs"


def spans(items):
    for span in items:
        yield span
        yield from spans(span.get("children") or [])


def agent_input(path):
    trace = json.loads(path.read_text())["traceSpans"]
    return next(s for s in spans(trace) if s["type"] == "agent")["input"]


cases = sorted(p.name for p in (LOGS / "v2-test-r1").glob("*.json"))
runs = [LOGS / f"v{v}-test-r{r}" for v in (2, 6) for r in (1, 2, 3)]
different = [f"{run.name}/{name[:-5]}" for name in cases for run in runs
             if agent_input(run / name) != agent_input(LOGS / "v2-test-r1" / name)]
print(f"test series: {len(cases)} cases, {len(cases) * len(runs)} runs, "
      f"{len(cases) * len(runs) - len(different)} with the agent input of v2 run 1, "
      f"different: {', '.join(different) or 'none'}")

shared = [p for p in sorted((LOGS / "v6-dev").glob("*.json")) if (EARLIER / "v2-dev" / p.name).exists()]
different = [p.stem for p in shared if agent_input(p) != agent_input(EARLIER / "v2-dev" / p.name)]
print(f"dev: {len(shared)} cases run by both (v2 on 2026-11-30), {len(shared) - len(different)} identical "
      f"agent input, different: {', '.join(different) or 'none'}")

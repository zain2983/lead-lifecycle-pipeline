#!/usr/bin/env python3
"""Did versions 2 and 5 send the model the same request? Compares the Agent block's recorded input (model,
messages, schema, temperature; the key is redacted in both) per case, from the saved run logs. No model, no Sim.
Usage, from the repo root: python3 docs/evidence/v5/compare-inputs.py
"""

import json
from pathlib import Path

LOGS = Path(__file__).resolve().parents[1] / "phase-6" / "logs"


def spans(items):
    for span in items:
        yield span
        yield from spans(span.get("children") or [])


def agent_input(path):
    trace = json.loads(path.read_text())["traceSpans"]
    return next(s for s in spans(trace) if s["type"] == "agent")["input"]


for split in ("dev", "test"):
    shared = [p for p in sorted((LOGS / f"v5-{split}").glob("*.json")) if (LOGS / f"v2-{split}" / p.name).exists()]
    different = [p.stem for p in shared if agent_input(p) != agent_input(LOGS / f"v2-{split}" / p.name)]
    print(f"{split}: {len(shared)} cases run by both, {len(shared) - len(different)} identical agent input, "
          f"different: {', '.join(different) or 'none'}")

"""Summarise `sim logs get <proposalRunId> --trace` JSON: names, statuses, durations, a few outputs.
Block inputs and outputs that carry contact fields are left out. Usage: python3 -I trace.py <file.json>"""
import json
import sys

d = json.load(open(sys.argv[1]))
d = d.get("data", d)
SHOW = {"Recheck", "Update Contact"}
print(
    f"run {d['runId']}  status={d['status']}  trigger={d['trigger']}  "
    f"deploymentVersionId={d['deploymentVersionId']}  cost={d['cost']['total']}  ms={d['totalDurationMs']}"
)


def walk(span, depth):
    line = f"{'  ' * depth}{span['name']}  [{span['type']}]  {span.get('status')}  {round(span.get('durationMs', 0))}ms"
    if span.get("tokens"):
        line += f" tokens={json.dumps(span['tokens'])}"
    out = span.get("output") or {}
    if span["name"] == "Approval" and "notificationResults" in out:
        line += f" notification={json.dumps(out['notificationResults'])}"
    if span["name"] in SHOW:
        line += f" out={json.dumps(out.get('result', out.get('output', out)) if span['name'] == 'Recheck' else {k: out.get(k) for k in ('success', 'contactId')})}"
    print(line)
    for child in span.get("children") or []:
        walk(child, depth + 1)


for span in d["traceSpans"]:
    walk(span, 1)
final = d["finalOutput"]["data"]
print("finalOutput:", json.dumps({k: final.get(k) for k in ("outcome", "mode", "contactId", "written", "quoteCheck")}))

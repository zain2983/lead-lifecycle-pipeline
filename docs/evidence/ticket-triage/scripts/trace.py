"""Summarise `sim logs get <proposalRunId> --trace` JSON: spans, the HTTP calls to the helpdesk, and whether the
model's input holds a contact detail. Usage: python3 -I trace.py <file.json>"""
import json
import re
import sys

d = json.load(open(sys.argv[1]))
d = d.get("data", d)
print(f"run {d['runId']}  status={d['status']}  deploymentVersionId={d['deploymentVersionId']}  "
      f"cost={d['cost']['total']}  ms={d['totalDurationMs']}")


def walk(span, depth):
    line = f"{'  ' * depth}{span['name']}  [{span['type']}]  {span.get('status')}  {round(span.get('durationMs', 0))}ms"
    if span.get("tokens"):
        line += f" tokens={json.dumps(span['tokens'])}"
    out = span.get("output") or {}
    if span["type"] == "api":
        line += f" method={(span.get('input') or {}).get('method')} http={out.get('status')}"
    if span["name"] == "Recheck":
        line += f" out={json.dumps(out.get('result'))}"
    if span["name"] == "Approval" and "notificationResults" in out:
        sent = [{k: n.get(k) for k in ("toolId", "success")} for n in out["notificationResults"]]
        line += f" notification={json.dumps(sent)}"
    if span["type"] == "agent":
        shown = json.dumps((span.get("input") or {}).get("messages", [])[1:])
        line += f" phone_in_model_input={bool(re.search(r'555-01', shown))} placeholder={'[phone]' in shown}"
    print(line)
    for child in span.get("children") or []:
        walk(child, depth + 1)


for span in d["traceSpans"]:
    walk(span, 1)
final = d["finalOutput"]
final = final.get("data", final)
print("finalOutput:", json.dumps({k: final.get(k) for k in ("outcome", "mode", "ticketId", "written", "quoteCheck", "replyCheck")}))

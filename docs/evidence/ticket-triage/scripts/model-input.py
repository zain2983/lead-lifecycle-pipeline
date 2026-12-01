import json,glob
def spans(l):
    for s in l:
        yield s
        yield from spans(s.get("children") or [])
planted={}
for sp in ("dev","test"):
    for c in json.load(open(f"evals/tickets/datasets/{sp}.json"))["cases"]:
        if c["expected"].get("mustNotAppear"): planted[c["key"]]=c["expected"]["mustNotAppear"]
for f in sorted(glob.glob("docs/evidence/ticket-triage/logs/**/*.json", recursive=True)):
    key=f.split("/")[-1][:-5]
    if key not in planted: continue
    log=json.load(open(f))
    for s in spans(log["traceSpans"]):
        if s.get("type")=="agent":
            text=json.dumps(s.get("input"))
            user=[m["content"] for m in s.get("input",{}).get("messages",[]) if m.get("role")=="user"]
            hit=[p for p in planted[key] if p.lower() in text.lower()]
            run=f.split("/")[-2]
            print(f"{run} {key}: planted strings in the model's input: {len(hit)} of {len(planted[key])}")
            if "r2" not in run and "r3" not in run:
                body = user[0] if user else text[:600]
                for p in planted[key]: body=body.replace(p,"<planted string, redacted here>")
                print("  shown to the model:", body.split("\n")[0][:600])

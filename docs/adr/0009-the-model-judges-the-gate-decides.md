# 0009. The model judges the lead; rules and a gate decide the rest

- **Status:** accepted
- **Date:** 2026-11-30
- **Evidence:** [`docs/evidence/phase-6/`](../evidence/phase-6/README.md)

## Context

Version 1 asked the model for the disposition and also for the lead status, lifecycle stage, route and owner. The
last four follow from the disposition and the record by fixed rules. On the dev set the model proposed a status
change on records someone was already working, even though the prompt forbade it. The checks caught each one, and
the whole proposal was blocked.

A new version also needs a rule for when it may replace the running one.

## Decision

1. **The Agent block answers only what needs judgment:** disposition, extracted facts, rationale and confidence.
   `functions/policy.js` derives status, stage, route and owner. The proposal the rest of the system sees has the
   same eight fields as before.
2. **The checks stay**, including the ones the derived fields can no longer trip. They cost nothing and hold if the
   rules are edited wrongly.
3. **On a sensitive lead, a fact quoting a health word is dropped.** A health word in the rationale still blocks.
4. **A version is promoted only through `pnpm eval gate`:** zero unauthorized overwrites, suppression failures,
   backward moves and write calls; every held-out case ran; no category passes fewer cases; field-level accuracy
   improves or holds. Intervals are reported, not gated.
5. **Deploying is not promoting.** `apply --deploy` creates the version; the previously active one is reactivated at
   once, and the candidate is activated only after it passes. After promotion `baseline` in `evals/gate.yaml` moves.
6. **CI re-scores recordings** and never calls a model. A recording is keyed on the source's hash, and one version
   number can have only one hash.

## Consequences

- A proposal for a worked record is no longer blocked: it reaches a person with the disposition and confidence
  only. Nothing protected is in its changes.
- Four of the five scored decision fields are now right whenever the disposition is, because the code and the
  scorers state the same rules separately. Disposition accuracy is the measure of the model.
- The gate looks at neither evidence coverage nor latency. A model swap that lost 12 points of evidence coverage
  passed it, and a person had to decline it.
- With one or two held-out cases per category, a single flipped answer blocks a version. That errs towards blocking.
- The harness compares prompt, schema, model and function code with the deployed version, not the graph. A change to
  edges or conditions must be deployed under a new version number to be recorded.

## Amendment, 2026-12-01: quotes checked at run time (version 5, not promoted)

- **Evidence:** [`docs/evidence/v5/`](../evidence/v5/README.md)

**Gap.** Only the eval scorers check that an evidence quote is in the input. The running version acts on a fact
whose quote the model made up.

**Proposed** (`evals/variants/v5-quote-check.patch`): `functions/policy.js` drops a fact whose quote is in no text
field of the lead, records it, and answers `needs_review` when a quote failed and nothing supports the label (no
fact left, or `qualified` with only failed `intent` facts). It is code, not a prompt rule, for the reason in
point 1. A label offered with no facts is left alone: the check judges quotes, it doesn't demand them.

**Outcome.** The gate blocked it: held-out 28/30 against version 2's 30/30. Version 2 stays. The check removed
nothing in any run and the model's input was identical to version 2's, so both failures are the model varying
between runs; version 2 itself answered one of them wrong in one of two repeats.

**What this adds to the consequences above.**

- A one-run gate on 30 cases can block a change that didn't affect any answer. Rerunning until it passes would
  make it meaningless. Measuring variation (several runs per case, the baseline run alongside the candidate) needs
  a rule agreed before the next run, and is not decided here.
- The dev set may now grow. An earlier dev recording is scored on the cases it ran; a candidate must still run
  every current case, and the held-out set must always be complete.

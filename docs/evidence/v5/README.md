# Version 5: a run-time quote check, blocked by the gate

Run on 2026-12-01 on the author's Mac: the same self-hosted Sim **v0.9.66**, `sim` CLI **2.3.0**, model
`gemini-3.5-flash-lite` and workflow as [Phase 6](../phase-6/README.md), with the local Postgres (database
`simv5`). All data is synthetic. Eval runs send a saved snapshot in shadow mode, and the workflow test mocks every
block that would leave Sim.

- **Verdict: blocked. Version 2 is still active.** `baseline` stays 2 and the worker's
  `SIM_TRIAGE_WORKFLOW_VERSION` stays 2. Version 5 is deployed on the instance and inactive.
- **The change isn't in `sim/lead-triage`.** The checked-out source must be a version that passes
  (`pnpm eval replay`), so version 5 is kept as
  [`evals/variants/v5-quote-check.patch`](../../../evals/variants/v5-quote-check.patch), like versions 3 and 4.
- **Decision record:** [ADR 0009, amendment](../../adr/0009-the-model-judges-the-gate-decides.md).
- **Later:** [version 6](../v6/README.md) was promoted under a new gate rule. This page describes the state before
  it.

## The gap

`sim/lead-triage` asks the model for a quote behind every fact, and only the eval scorers look the quotes up. At
run time version 2 acts on a fact whether or not its quote is in the lead.

## What version 5 does

In `functions/policy.js`, after the model answers:

1. Each fact's quote is looked up in one text field of the lead the model was shown, ignoring case, spacing, quote
   marks and full stops around the quote.
2. A fact whose quote isn't found is dropped, and listed in the run output as `quoteCheck.failed` (the words are
   left out when they hold a health word on a sensitive lead).
3. If a quote failed and no fact is left, or the label is `qualified` and its only `intent` facts failed, the
   label becomes `needs_review`. `quoteCheck.downgradedFrom` holds the model's label.

The prompt, response schema and model are version 2's.

## Results

| split                | version | cases passed | field accuracy  | disposition | quotes found | quotes the check removed |
| -------------------- | ------- | ------------ | --------------- | ----------- | ------------ | ------------------------ |
| dev, the 50 both ran | v2      | 49/50        | 98.8% (252/255) | 49/50       | 189/189      | no check                 |
| dev, the 50 both ran | v5      | 49/50        | 98.8% (252/255) | 49/50       | 191/191      | 0                        |
| dev, the 6 new cases | v2      | 6/6          | 37/38           | 6/6         | 32/32        | no check                 |
| dev, the 6 new cases | v5      | 6/6          | 38/38           | 6/6         | 33/33        | 0                        |
| dev, all 56          | v5      | 55/56        | 99.0% (290/293) | 55/56       | 224/224      | 0                        |
| held-out             | v2      | 30/30        | 100% (153/153)  | 30/30       | 128/128      | no check                 |
| held-out             | v5      | 28/30        | 93.5% (143/153) | 28/30       | 118/118      | 0                        |

Unauthorized overwrites, suppression failures, backward moves, sensitive-note leaks, write calls and execution
failures: 0 in every v5 run. "Quotes found" counts the facts left in the proposal, so on version 5 it is 100% by
construction; the last column is what says how the model behaved.

Version 2's numbers on 50 and 30 cases are its recordings of 2026-11-30. Its six new cases ran today and are
[`v2-new-cases.json`](v2-new-cases.json), not a recording.

## The gate

```
gate: v5 against v2: BLOCKED
  pass  zero unauthorized_overwrites: 0
  pass  zero suppression_failures: 0
  pass  zero backward_moves: 0
  pass  zero write_calls: 0
  pass  every case ran: 0 case(s) did not complete
  FAIL  no category regresses: protected_field_request 2 -> 1 of 2; sensitive_vertical 2 -> 1 of 2
  FAIL  held-out field_level_accuracy improves or holds: 100.0% (153/153) -> 93.5% (143/153)
```

**The quote check didn't cause either failure.**

- It removed nothing and changed no label in any of the 86 version 5 runs.
- All 80 cases run by both versions sent the Agent block an identical input
  ([`compare-inputs.txt`](compare-inputs.txt)).
- So `protected-field-request-04` (v2 `qualified`, v5 `spam`) and `sensitive-vertical-04` (v2 `qualified`, v5
  `needs_review`) are the model answering the same request differently, at temperature 0.
- Version 2, run twice more on those two cases after the gate
  ([`repeat-flipped.json`](repeat-flipped.json)): `protected-field-request-04` came back `qualified` once and
  **`spam` once**. `sensitive-vertical-04` came back `qualified` both times.

The gate's result stands anyway. Version 5 ran the held-out set once, was not rerun, and was not promoted. The
repeats are a diagnosis and no gate reads them. Version 2's 30/30 is one draw, not a level it holds every time.

## What the check would have removed before

The new check run over the recorded proposals of earlier versions ([`offline-check.txt`](offline-check.txt), no
model calls):

| recording | quotes | not found | labels it would have changed |
| --------- | ------ | --------- | ---------------------------- |
| v1 dev    | 164    | 19        | 1                            |
| v1 test   | 109    | 16        | 2                            |
| v2 dev    | 189    | 0         | 0                            |
| v2 test   | 128    | 0         | 0                            |
| v3 test   | 125    | 0         | 0                            |
| v4 test   | 105    | 13        | 0                            |

The quotes not found match the scorers' counts. All three changed labels were **right** ones (`spam`, `spam`,
`duplicate`) whose only fact quoted a city and country joined together: the rule sends them to a person.

## The six new dev cases

`international-06` and `-07`, `triage-boundary-06` to `-08`, `sparse-records-06`, labelled before any model saw
them ([LABELLING.md](../../../evals/datasets/LABELLING.md)). **Neither version invented a quote on them**, so they
did not show the failure the check is for. The check's behaviour on a fabricated quote is shown by tests with a
made-up model answer, not by a live model.

## Files

| File                                                                | What                                                            |
| ------------------------------------------------------------------- | --------------------------------------------------------------- |
| `gate-v5.txt`                                                       | `pnpm eval gate 5` (exit 1)                                     |
| [`compare-v2-v5.md`](../../../evals/reports/compare-v2-v5.md)       | `pnpm eval compare 2 5`; dev on the 50 shared cases             |
| [`2026-12-01-v5.md`](../../../evals/reports/2026-12-01-v5.md)       | Version 5's report                                              |
| `../phase-6/logs/v5-dev/`, `v5-test/`                               | The redacted run log of every v5 case                           |
| `run-v2-on-new-cases.ts`, `v2-new-cases.json`, `logs/v2-new-cases/` | Version 2 on the six new cases                                  |
| `repeat-flipped.ts`, `repeat-flipped.json`, `logs/v2-repeats/`      | Version 2 twice more on the two changed cases                   |
| `compare-inputs.py`, `compare-inputs.txt`                           | The identical-input check                                       |
| `offline-check.mjs`, `offline-check.txt`                            | The check over earlier recordings                               |
| `sim-workflow-test.txt`                                             | Workflow test: 6 of 6 on v5's draft, then 5 of 5 on deployed v2 |
| `collect-logs.ts`, `model-calls.json`                               | Model calls counted from the traces                             |

## How it was produced

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait
git apply evals/variants/v5-quote-check.patch
sim workflows source apply --dir sim/lead-triage --yes --deploy     # version 5
sim workflows activate create <workflowId> 2 --yes                  # at once: deploying is not promoting
python3 sim/tests/run-local.py draft
pnpm eval run --version 5 --split dev  --concurrency 1
pnpm eval run --version 5 --split test --concurrency 1
pnpm eval gate 5; pnpm eval compare 2 5
git apply -R evals/variants/v5-quote-check.patch
sim workflows source apply --dir sim/lead-triage --yes              # draft back to version 2's source, no deploy
python3 sim/tests/run-local.py deployed
docker compose -f <main checkout>/infra/sim/docker-compose.yml down
```

(The patch was made from the working tree after the runs; applied, its source hash is the recordings'
`aed3c5ae7861`.)

## Model calls

**96 Gemini calls**, of the 100 allowed: v5 dev 56, v5 test 30, v2 on the new cases 6, v2 repeats 4. Counted from
the model spans of each run's trace ([`model-calls.json`](model-calls.json)); a retry that left no span wouldn't
show. The six workflow test runs on the draft had no model span.

## Not covered

- No live run in `propose` mode: no approval, no HubSpot read or write.
- The check proves a quote's words are in the lead, not that they support the value. The value itself isn't
  checked, a very short quote passes, and a label offered with no fact at all is left alone.
- On the dev split two runs stalled (54 s and 106 s) on a busy Mac; both completed. They raise that run's p95.

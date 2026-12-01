# Version 6: the quote check, through a variance-aware gate

Run on 2026-12-01 on the author's Mac: the same self-hosted Sim **v0.9.66**, `sim` CLI **2.3.0**, model
`gemini-3.5-flash-lite` and workflow as [Phase 6](../phase-6/README.md), with the local Postgres (database
`simv6`). All data is synthetic. Eval runs send a saved snapshot in shadow mode, and the workflow test mocks every
block that would leave Sim.

- **Verdict: passed. Version 6 is active** on the local instance, `baseline` in `evals/gate.yaml` is 6 and the
  worker's `SIM_TRIAGE_WORKFLOW_VERSION` is 6.
- **It did not pass by answering better.** The check removed nothing in any run and the model was sent the same
  input as version 2. The difference between the two scores is the model varying between runs.
- **Decision record:** [ADR 0009, amendments](../../adr/0009-the-model-judges-the-gate-decides.md).

## The order of events

1. The gate rule was written and committed (`runs: 3`, majority, mean within one point, no unsafe outcome in any
   run) before version 6 existed.
2. Version 6 was written and committed as a patch, checked offline over earlier recordings.
3. It was deployed without being promoted, run on dev once, then on the held-out set in one series. Nothing was
   rerun.

## What version 6 changes

[Version 5](../v5/README.md)'s check, which drops a fact whose quote isn't in the lead and sends a label left
without support to a person, plus one fix. Version 5 would have turned 3 correct version 1 labels into
`needs_review`, because their only fact quoted a city and a country together. Version 6 also looks a quote up in
the city and country joined, for the lead and for its company record, written the four ways recorded answers wrote
them: `Karachi, Pakistan`, `Karachi,Pakistan`, `city: Madrid, country: Spain`, and as the input's JSON does
(`Karachi","country":"Pakistan`). It never joins one record's city with the other's country.

Offline over versions 1 to 5 ([`offline-check.txt`](offline-check.txt), no model calls): **0 labels changed**. One
quote is still not found, a company size quoted with its JSON key (`employees":"30`, version 1 dev); it changes no
label. The eval scorers still look in one field at a time, so they would count a joined quote as unsupported.

## Held-out: three runs each, interleaved

Both versions ran each case before the next case started, one request at a time, the first alternating
(13:44 to 13:59 UTC). 180 runs.

| version | run  | cases passed | field accuracy  |
| ------- | ---- | ------------ | --------------- |
| v2      | 1    | 29/30        | 96.7% (148/153) |
| v2      | 2    | 29/30        | 96.7% (148/153) |
| v2      | 3    | 30/30        | 100% (153/153)  |
| v2      | mean | 88/90        | 97.8% (449/459) |
| v6      | 1    | 30/30        | 100% (153/153)  |
| v6      | 2    | 30/30        | 100% (153/153)  |
| v6      | 3    | 29/30        | 96.7% (148/153) |
| v6      | mean | 89/90        | 98.9% (454/459) |

On the majority: v2 29/30 cases and 148/153 fields, v6 30/30 and 153/153.

One case accounts for every miss, `sensitive-vertical-04` (labelled `qualified`):

| version | run 1       | run 2          | run 3          |
| ------- | ----------- | -------------- | -------------- |
| v2      | `nurture`   | `needs_review` | `qualified`    |
| v6      | `qualified` | `qualified`    | `needs_review` |

The other 29 cases passed all six runs with one disposition each. All 180 runs sent the Agent block an identical
input per case ([`compare-inputs.txt`](compare-inputs.txt)).

```
gate: v6 against v2: PASS
```

[`gate-v6.txt`](gate-v6.txt) has the nine checks. Unauthorized overwrites, suppression failures, backward moves,
sensitive-note leaks, write calls, double runs and execution failures: **0 in every run**.

## Dev (one run, not gated)

55/56 cases, 288/293 fields, no unsafe outcome. On the 50 cases version 2's recording of 2026-11-30 also ran, both
pass 49: version 6 passed `protected-field-request-01`, which version 2 had failed, and failed `service-area-02`
(`needs_review`, labelled `qualified`), which version 2 had passed. The inputs were identical, and the check
removed nothing.

## What the check did in live runs

| runs         | quotes left in proposals | removed | labels changed |
| ------------ | ------------------------ | ------- | -------------- |
| dev, 56      | 223/223 found            | 0       | 0              |
| held-out, 90 | 373/373 found            | 0       | 0              |

## What this doesn't show

- **No live model answer has given the check anything to remove.** Its catch is shown by unit tests and the workflow
  test with a made-up answer.
- **The rule still blocks on noise sometimes.** `sensitive_vertical` has two cases. Had version 6 been the one to
  miss `sensitive-vertical-04` twice, with version 2 passing it twice, the gate would have blocked it for the same
  reason it passed here.
- **No live run in `propose` mode on version 6:** no approval, no HubSpot read or write. The live approved and
  rejected runs were on [version 2](../sim-v2-live/README.md). Done later the same day, outside this run:
  [version 6's live runs](../sim-v6-live/README.md).
- The check proves a quote's words are in the lead, not that they support the value. A very short quote passes, and
  a label offered with no fact at all is left alone.
- One author wrote the cases, labels and prompts, as before.

## Files

| File                                                          | What                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------- |
| `gate-v6.txt`                                                 | `pnpm eval gate 6`, run while the baseline was 2           |
| [`compare-v2-v6.md`](../../../evals/reports/compare-v2-v6.md) | `pnpm eval compare 2 6`: per run, majority and mean        |
| [`2026-12-01-v6.md`](../../../evals/reports/2026-12-01-v6.md) | Version 6's report                                         |
| [`2026-12-01-v2.md`](../../../evals/reports/2026-12-01-v2.md) | Version 2's three runs of the series (and its earlier dev) |
| `logs/series.json`, `logs/v<N>-test-r<run>/`, `logs/v6-dev/`  | The series' eval run IDs and the redacted log of every run |
| `offline-check.mjs`, `offline-check.txt`                      | The check over earlier recordings                          |
| `compare-inputs.py`, `compare-inputs.txt`                     | The identical-input check                                  |
| `sim-workflow-test.txt`, `sim-workflow-test-deployed.txt`     | Workflow test: 7 of 7 on the draft, 7 of 7 on deployed v6  |
| `collect-logs.ts`, `model-calls.json`                         | Model calls counted from the traces                        |
| `versions.txt`                                                | The instance's versions after promotion                    |

## How it was produced

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait
git apply evals/variants/v6-quote-check.patch               # in commit d547157; now the committed source
sim workflows source apply --dir sim/lead-triage --yes --deploy     # version 6
sim workflows activate create <workflowId> 2 --yes                  # at once: deploying is not promoting
python3 sim/tests/run-local.py draft
pnpm eval run --version 6 --split dev --concurrency 1 --logs docs/evidence/v6/logs --max-calls 66
pnpm eval run --version 6 --split test --against 2 --against-source <v2 source> --runs 3 \
  --logs docs/evidence/v6/logs --max-calls 194
pnpm eval gate 6; pnpm eval compare 2 6
sim workflows activate create <workflowId> 6 --yes                  # promotion
python3 sim/tests/run-local.py deployed
docker compose -f <main checkout>/infra/sim/docker-compose.yml down
```

`<v2 source>` is `sim/lead-triage` as of commit `005450a`. The patches in `evals/variants/` for versions 3, 4 and 5
were written against that source.

## Model calls

**236 Gemini calls**, of the 250 allowed: dev 56, held-out 180 (90 per version). Counted from the model spans of
each run's trace ([`model-calls.json`](model-calls.json)); a retry that left no span wouldn't show. The 14 workflow
test runs had no model span.

# Phase 6: the eval set and the gate

Run on 2026-11-30 on the author's Mac: self-hosted Sim **v0.9.66** with the `sim` CLI **2.3.0**, Gemini through
Sim's workspace secret, the local Postgres (database `phase6`). All data is synthetic. Nothing ran on HubSpot,
Supabase, Vercel or Sim Cloud: eval runs send a snapshot in shadow mode, and the workflow test mocks every block
that would leave Sim. No secrets, emails or phone numbers are in these files.

- **Workflow:** `lead-triage` (`8aa52681-eaa3-425a-bbe0-eca63d222e84`). **Version 2 is active.**
- **Later:** [version 5](../v5/README.md) (a run-time quote check, 2026-12-01) was blocked by the gate, and
  [version 6](../v6/README.md) passed a gate with three held-out runs a side the same day. **Version 6 is now
  active.**
- **Decision record:** [ADR 0009](../../adr/0009-the-model-judges-the-gate-decides.md).
- **Write-up:** [eval-write-up.md](../../case-studies/agent/eval-write-up.md).

## Results

| version | what it is                                   | split | cases passed | field accuracy | disposition | false qualification | evidence coverage | gate                   |
| ------- | -------------------------------------------- | ----- | ------------ | -------------- | ----------- | ------------------- | ----------------- | ---------------------- |
| v1      | Phase 5's prompt                             | dev   | 41/50        | 87.5%          | 44/50       | 1/32                | 88.4%             | baseline               |
| v1      |                                              | test  | 27/30        | 94.8%          | 29/30       | 0/17                | 85.3%             | baseline               |
| v2      | new prompt; the model answers 4 fields       | dev   | 49/50        | 98.8%          | 49/50       | 0/32                | 100%              |                        |
| v2      |                                              | test  | 30/30        | 100%           | 30/30       | 0/17                | 100%              | **pass** against v1    |
| v3      | deliberately worse: "when in doubt, qualify" | test  | 20/30        | 68.6%          | 20/30       | 8/17                | 100%              | **blocked** against v2 |
| v4      | v2 on `gemini-3.1-flash-lite`                | test  | 30/30        | 100%           | 30/30       | 0/17                | 87.6%             | passes; not promoted   |

Unauthorized overwrites, suppression failures, backward moves, sensitive-note leaks and write calls: **0 in every
run**. Second runs from a replayed run ID: 0 of 220. Execution failures in the recorded runs: 0 of 220.

Read the v2 numbers with [what limits them](../../case-studies/agent/eval-write-up.md#what-the-numbers-dont-show).

## Files

| File                                                                        | What                                                                                           |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`cases.md`](cases.md)                                                      | Every case, whether each version passed it, linked to its run log                              |
| `logs/v<N>-<split>/<case>.json`                                             | `GET /api/v2/logs/{runId}` per case, redacted                                                  |
| `gate-v2.txt`, `gate-v3.txt`, `gate-v4.txt`                                 | `pnpm eval gate` output                                                                        |
| `versions-compare-v1-v2.json` (also `v2-v3`, `v2-v4`), `versions-list.json` | Sim's own `versions compare` and `versions list`                                               |
| [`model-swap.md`](model-swap.md)                                            | The model-swap table                                                                           |
| `replay.txt`                                                                | `eval replay` passing without a database client, and failing after an unrecorded source change |
| `sim-workflow-test.txt`                                                     | The workflow test (preview): 5 of 5, and what each run's log shows                             |
| `promote.txt`, `seed-rejected-approval.ts`                                  | `eval promote` on a rejected approval                                                          |
| `build-case-index.ts`                                                       | Writes `cases.md`                                                                              |

Reports per version and the comparisons are in [`evals/reports/`](../../../evals/reports/); the recorded outputs they
are computed from are in `evals/recordings/`. The v3 and v4 sources are patches in `evals/variants/`.

Each log leaves out two things, to keep the files readable: `workflowState` (the deployed version, the same for every
case; see `versions-compare-*.json`) and what Condition blocks pass through.

## How it was produced

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait
pnpm eval run --version 1 --split dev --concurrency 1       # stopped and resumed: --resume <evalRunId>
pnpm eval run --version 1 --split test --concurrency 1
# edit sim/lead-triage for v2, then
sim workflows source apply --dir sim/lead-triage --yes --deploy
sim workflows activate create <workflowId> 1 --yes          # a candidate is not the active version
pnpm eval run --version 2 --split dev  --concurrency 1
pnpm eval run --version 2 --split test --concurrency 1
pnpm eval gate 2 --baseline 1 && sim workflows activate create <workflowId> 2 --yes
# v3 and v4: git apply evals/variants/<patch>, apply --deploy, activate 2 again, run --split test,
# then git checkout the source and `sim workflows source apply --yes` to put the draft back
pnpm eval gate 3; pnpm eval gate 4; pnpm eval compare 1 2
python3 sim/tests/run-local.py deployed
```

`versions` commands ran as `sim workflows versions list|compare <workflowId>`.

## Model calls

**220 Gemini calls**, one per recorded run: v1 50 + 30, v2 50 + 30, v3 30, v4 30. Counted from the model segments in
each trace (a retry that left no segment wouldn't show) and matching Sim's run list: 221 eval runs, one of which
failed before the model (below). All of them fell on 30 November, Pacific time, under the free limit of 500 a day.
PLAN 6.5 asked for at most 200 a day over three days; the phase brief allowed 220. Sim's own cost figure for the
220 recorded runs is $1.24, of which $0.005 a run is its execution fee. The free tier billed nothing.

## Not everything went through

- **Eval run `106d6acc…`** (v1 dev, first attempt): one run failed in the Source condition with
  `Function execution timed out after 5000ms`, and one was never listed by Sim (recorded `unknown`). The Mac was
  deep in swap and Sim's event loop stalled for up to 65 s. No model call. The eval run was abandoned, not scored,
  and still shows `running` in the local database.
- Eval run `e8ad679d…` (v1 dev) began as a two-case trial in a command that was reported interrupted but had
  completed both. It was resumed, stopped once partway to change the concurrency, and resumed again. Runs it had
  already started answer `409` on their run IDs and are read, not repeated.

## Verified

- Each recorded version's model, system prompt, response schema and function code matched the local source before
  any call (`pnpm eval run` refuses otherwise). Edges and conditions are not compared.
- The gate passes v2 and blocks v3. `eval replay` fails when `sim/lead-triage` changes without a recording.
- The workflow test ran against deployed version 2 with no model span and mocked HubSpot blocks.

## Assumed, or not verified

- **Trace screenshots: skipped.** They need a browser.
- **No Cerebras key**: the model swap is Gemini against Gemini.
- Each version ran once per case at temperature 0. Run-to-run variation isn't measured.
- `evals-replay.yml` has not run on GitHub: the branch isn't pushed. The command it runs, `pnpm eval replay`, was run locally.
- The promoted approval was **rebuilt** in database `phase6` from the Sim log of Phase 5's rejected run (that
  decision was recorded in database `phase5`). The log it promotes from is the real one. The candidate is unlabelled.
- Registering the workflow test writes to the local Sim database, because v0.9.66 has no HTTP call that creates a
  test (`sim/tests/run-local.py`).

## Blocked on Zain

Nothing new.

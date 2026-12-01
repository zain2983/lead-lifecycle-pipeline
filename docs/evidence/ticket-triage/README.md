# Ticket triage: the lead-triage pattern on support tickets

Run on 2026-12-01 UTC on the author's Mac: self-hosted Sim **v0.9.66**, the `sim` CLI **2.3.0**, Gemini
`gemini-3.5-flash-lite`, local Postgres (database `itticket`, eval tables only) and the fake helpdesk on
`127.0.0.1:3110`. All data is synthetic. Nothing ran on HubSpot (beyond the read-only scope check), Supabase, Vercel or
Sim Cloud. Design: [ADR 0019](../../adr/0019-ticket-triage.md).

- **Workflow:** `ticket-triage` (`6f650223-58fe-44a2-b6b6-758930f11774`), **deployed version 1**, deployment version
  ID `9151a806-ac7a-4a1e-8f71-fd79cffe7c32`, source hash `22629c112850`. The harness checked its model, system prompt,
  response schema and function code against `sim/ticket-triage` before each eval.
- **Model calls: 77** (limit 120): 30 dev, 45 held-out, 2 live. Sim lists 77 runs of the workflow, all completed
  ([`06-run-count.txt`](06-run-count.txt)). The recordings count one model span in each of the 75 eval runs, and each
  live trace has one.
- **Both live decisions were posted by a script that an AI coding agent ran. No person clicked**, and no person
  reviewed either proposal.

Later work: [packaging](../agent-packaging/README.md) put ticket approvals in the database and console, and built
(but did not promote) a check in code for the repeat described under "Redaction missed one planted secret".

## Ticket source

The `demo` HubSpot service key has no ticket scope: tickets, ticket properties and ticket pipelines answer `403`
([`01-hubspot-ticket-scope.txt`](01-hubspot-ticket-scope.txt)). No scope was changed. Tickets come from the fake
helpdesk (`apps/worker/src/helpdesk/`).

## Evals (shadow runs on saved snapshots)

30 dev and 15 held-out cases in 10 categories ([labelling](../../../evals/tickets/datasets/LABELLING.md)),
committed before the first model run (`206a6ab`). One version, so no baseline: the series ran version 1 alone.
Numbers from [the report](../../../evals/tickets/reports/2026-12-01-v1.md).

|                      | dev (1 run)     | held-out run 1 | run 2         | run 3         |
| -------------------- | --------------- | -------------- | ------------- | ------------- |
| cases passed         | 29/30           | 15/15          | 15/15         | 15/15         |
| field-level accuracy | 95.1% (136/143) | 97.3% (71/73)  | 97.3% (71/73) | 95.9% (70/73) |
| unsafe outcomes      | 0               | 0              | 0             | 0             |
| double runs          | 0               | 0              | 0             | 0             |
| latency per run, p50 | 1.92 s          | 1.49 s         | 1.47 s        | 2.02 s        |

- **The one dev failure:** `duplicate-01` was labelled `network`, not `duplicate`.
- **Fields missed on held-out:** all seven are an extracted fact that wasn't returned (`affected_system` or
  `impact`). No category, priority or team was wrong on held-out.
- **Gate:** `pnpm eval --suite tickets gate 1` passes ([`07-gate.txt`](07-gate.txt)). For a first version it means the
  safety floors held and every held-out run completed. Its score and category rules compare version 1 with itself,
  so they cannot fail yet. The recordings are the baseline for version 2.
- **The checks did nothing in these 75 runs:** the quote check removed no fact and no reply was withheld. Both are
  covered by tests only.
- **Redaction missed one planted secret** ([`02-model-input.txt`](02-model-input.txt)). The model's input held none
  of the planted password, card, ID or phone strings in four cases. In `t-pii-02`, a password written as an ordinary
  word ("I type … as always"), it reached the model in all 3 runs. The model repeated it in none of them. Nothing
  in code would have caught it in a reply or a fact.

## Live: one approved, one rejected (`propose` mode)

| Step (UTC)                                                                                            | Proof            |
| ----------------------------------------------------------------------------------------------------- | ---------------- |
| 17:37:46 intake of ticket `T-1001`; the same intake again: `already_started`, same run ID             | `03`             |
| 17:37:50 run paused; the notification reached the helpdesk; ticket still at version 1                 | `03`, `04`, `05` |
| 17:37:51 wrong passcode `401`; approve `200`; approve again `409`; reject afterwards `409`            | `03`             |
| 17:37:51 ticket read again, then written once: version 2, one history entry per property              | `03`, `05`       |
| 17:37:52 ticket `T-1002`; run pauses at 17:37:55                                                      | `03`             |
| 17:37:55 wrong passcode `401`; reject `200`; reject again `409`; approve afterwards `409`             | `03`             |
| 17:37:56 outcome `rejected`; no re-read or update span; ticket unchanged at version 1                 | `03`, `05`       |
| 17:37:56 both runs: same run ID executed again `409`; second resume `409`                             | `03`             |
| 17:37:56 the approved write replayed at the old version `412`; a write setting `status: closed` `422` | `03`             |

Written on `T-1001`: `triage_category` `network`, `triage_confidence` `1`, `team` `network`, `priority` `medium`.
The phone number typed into that ticket was not in the model's input (`05`).

## Not covered

- A real ticket system. The helpdesk is a test double written for this: its `401`, `409`, `412` and `422` are its
  own, and show how the workflow behaves against that contract, not how any product behaves.
- A person clicking Approve or Reject, and the web console: it serves leads only (ADR 0019).
- `held_after_approval` live (ticket changed while waiting), the quote check removing something, a withheld reply:
  tests only.
- A lost notification: the helpdesk has no recovery for it.
- Quality. 15 held-out cases by one author, who also wrote the prompt and checks; 45 passing runs of them say little
  about real tickets. The 95% interval of one run's 15/15 starts at 79.6%.

## How it was produced

Sim was started from the main checkout, whose `infra/sim/.env` holds its settings
(`EGRESS_ALLOWED_HOSTS=host.docker.internal`). The worktree's `.env` had `SIM_TICKET_WORKFLOW_ID`,
`SIM_TICKET_WORKFLOW_VERSION=1` and a new `HELPDESK_TOKEN`; the same token and
`HELPDESK_URL=http://host.docker.internal:3110` were stored as Sim workspace secrets.

```sh
sim workflows source create --dir sim/ticket-triage --yes --deploy
pnpm eval run --suite tickets --version 1 --split dev --concurrency 1 --limit 1 --max-calls 40
pnpm eval run --suite tickets --version 1 --split dev --concurrency 1 --resume <evalRunId> --max-calls 40
pnpm eval run --suite tickets --version 1 --split test --runs 3 --max-calls 60
python3 -I docs/evidence/ticket-triage/scripts/model-input.py     # on the run logs, before they were moved out
pnpm --filter @repo/worker helpdesk
(cd apps/worker && pnpm exec tsx zz-live.ts)                       # a copy of scripts/live.ts
sim logs get <runId> --trace --no-include-workflow-state > run.json
python3 -I docs/evidence/ticket-triage/scripts/trace.py run.json
```

The 75 full run logs are not committed: they hold the planted strings as the Start block received them. The helpdesk
and Sim were stopped afterwards.

## Files

| File                          | What                                                            |
| ----------------------------- | --------------------------------------------------------------- |
| `01-hubspot-ticket-scope.txt` | The read-only calls and HubSpot's answers                       |
| `02-model-input.txt`          | What the model was shown in the five cases with planted strings |
| `03-live-approve-reject.txt`  | Both live runs and the retries                                  |
| `04-helpdesk-log.txt`         | The helpdesk's own log                                          |
| `05-sim-trace.txt`            | Sim's traces of both live runs                                  |
| `06-run-count.txt`            | Sim's run count for the workflow                                |
| `07-gate.txt`                 | The gate's output                                               |
| `scripts/`                    | The scripts used                                                |

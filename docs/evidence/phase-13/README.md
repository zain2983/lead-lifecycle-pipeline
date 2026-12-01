# Phase 13: reconciliation, monitoring and QA

- **Date:** 2026-12-01. **Branch:** `phase/13`, with `main` merged up to PR #25. **Machine:** macOS, Postgres 17
  in `llp-postgres-1`, database `phase13` on `localhost:5433`. Sim stayed stopped.
- **No call was made to HubSpot, Meta, Google, Slack, Sentry or Better Stack.** Every platform answer below
  came from an **in-process fake** and is not a platform response. Traffic is simulated.
- Dates inside the files follow the machine's clock on the day of the run.

## Done when (PLAN 13)

| Condition                                                                                   | State                                                                            |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A seeded month reconciles with unexplained gap = 0 on local Postgres with mock destinations | **Met** (test, `01`)                                                             |
| The incident drill runs from injection to a verified fix                                    | **Met** (test, [`incident/`](incident), [write-up](../../qa/incident/README.md)) |
| Both timed drills are written up                                                            | **Not met**: the author's practice. The tool and instructions exist              |
| A non-engineer has read the QA write-up and could act on it                                 | **Not met**: nobody has read it yet                                              |

## Files

| File                 | What it shows                                                                                               | How it was made                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `01-seeded-month.md` | 30 days: 190 stored visits, 153 leads, 158 HubSpot changes, 274 conversions × 2 destinations. Unexplained 0 | `TEST_REPORT_FILE=… vitest run month` |
| `02-trace.md`        | 10 sampled records, seven checks each                                                                       | `TEST_TRACE_FILE=…`, same run         |
| `03-tests.txt`       | 25 worker tests (month, incident, retention, commands) and 27 reconciliation tests                          | the commands at the top of each block |
| `04-cli.txt`         | `scenario random`, `reconcile --drill`, `trace --drill`, retention dry run, alerts off                      | the real commands                     |
| `05-explain.txt`     | Query plans before and after the new indexes                                                                | `explain.sh phase13` (rolled back)    |
| `incident/`          | Daily counts, the fake Slack messages, reports, trace, redirect log lines                                   | `DRILL_OUT=… vitest run incident`     |

**`01-seeded-month.md` and `02-trace.md` were regenerated on 2026-12-01** with the same commands on branch
`fix/followups-1` (database `followups`), under `routing-2` and `recon-2`
([followups-1](../followups-1.md)). Against the first run (`routing-1`), the repeat-submission rule withholds 4
more Google and 6 more Meta conversions; the click dates moved by one day. The other files are the original ones.
The incident drill was re-run too: its daily counts were the same, a day later, so its files weren't replaced.

Numbers that matter:

- **Month:** at the lead hop 136 of 153 passed, 16 excluded (12 repeat submissions, 4 with no HubSpot portal),
  1 lost (a forced dead-letter). Google: 119 of 274 released, 114 processed. Meta: 67 released, 62 processed,
  5 refused by the fake.
- **Incident:** conversions with no click ID went from 2 of 18 to 17 of 17 and 24 of 24, then 1 of 23.
- **Diagnostics:** stage-change query 74.6 ms → 2.7 ms; four indexes added, one measured and not added
  ([notes](../../../sql/diagnostics/README.md)).

## What the checks caught while building

- A one-day reconciliation called older leads' stage changes unexplained. Fixed; the month test now also
  reconciles each day alone.
- The simulator held waiting follow-ups in memory, so the report correctly said nothing would move them.
- On the shared development database, a whole-database run reports test rows that have no queued job. That is
  the rule working, not a defect in the counting.

## Not proven

- Anything a platform does, and the alerts against the real Slack, Sentry and Better Stack (**untested against
  the real service**).
- `reconcile.yml` and the changed `sweeper.yml` on GitHub Actions (nothing was pushed).
- The trace's CRM check against real HubSpot (`--read-crm`), and its Google action-name check against a
  configured account.
- Speed at volume: the reconciliation was run on hundreds of leads, not tens of thousands.
- The simulator is not the web app: it writes the rows `/api/lead` and the webhook intake write.

## Blocked on Zain

1. Run two timed drills and write them up (`docs/qa/drills/README.md`).
2. Ask someone who isn't an engineer to read `docs/qa/launch-readiness.md`; note what they would do.
3. Accounts for alerts (all free): a Slack incoming webhook, a Sentry cron monitor, a Better Stack heartbeat
   (period 10 minutes). Add `SLACK_WEBHOOK_URL`, `SENTRY_CRON_URL`, `BETTERSTACK_HEARTBEAT_URL` as
   `production` secrets and send one test of each.
4. The retention periods are accepted (ADR 0013, 2026-12-01). Set the repository variable
   `RETENTION_APPLY=true` to let it delete. Until then the daily job only counts.

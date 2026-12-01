# 0015. Retention: what grows with traffic is deleted, the ledger isn't

- **Status:** accepted (Phase 14), the periods, the `consent_record` exception and the 250 MB ceiling (for the
  demo) included. Tested locally; `RETENTION_APPLY` stays off until there is live data, so nothing is deleted
  on the hosted database
- **Date:** 2026-12-01
- **Evidence:** [`docs/evidence/phase-14/load.md`](../evidence/phase-14/load.md)

## Context

The free database must stay under 250 MB. At 49,949 conversions it was 373 MB. `/api/collect` is public and
writes a visit and a consent row per visitor; its rate limit is per address, so visits had no ceiling.

## Decision

All through the daily `pnpm ops retention` job (`apps/worker/src/ops/retention.ts`):

| What                                                 | Kept                                 | Why that long                                                                 |
| ---------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| Visits without a lead, no click ID                   | 30 days                              | the reconciliation's default range                                            |
| Visits without a lead, with a click ID               | 90 days                              | the capture cookie and Google's click window                                  |
| All visits without a lead                            | newest 50,000, clicked ones first    | a ceiling under a flood; visits seen in the last day are never deleted for it |
| Banner consent rows of deleted visits                | deleted with them                    | they are the reason behind no decision                                        |
| Completed and cancelled queue jobs                   | 40 days                              | the reconciliation explains skipped changes with them (ADR 0013)              |
| Failed and dead-lettered jobs                        | 90 days, pg-boss                     | deleting a failed job releases its contact (ADR 0002)                         |
| Ledger, conversions, leads, CRM events, lead consent | kept; lead PII erased after 400 days | reconciliation and audit                                                      |
| Ticket runs and approvals (ADR 0019)                 | kept; their text erased at 400 days  | the same period as a lead's, counted from the ticket's intake                 |

- **pg-boss 12 has no archive table.** Its setting is `deleteAfterSeconds` per queue, one value for completed
  and failed jobs alike. The queues keep it at 90 days for the failed ones, and the retention job deletes
  finished ones earlier.
- **`consent_record` was append-only with no exception.** Migration `20261203000000_consent_retention` allows
  one DELETE: a row of no lead, whose visit is gone, named by no lead, more than a day old by the database's
  clock. UPDATE, TRUNCATE and every other DELETE are still refused.

## Consequences

- A reconciliation of click dates older than 40 days reports skipped changes as unexplained, and counts fewer
  visits. `ops backfill` over such a range would queue those changes again; the ledger stops a second send.
- A visitor who returns after their visit was deleted gets a new session. Click IDs still in the form or the
  capture cookie are unaffected.
- The kept rows have no rule: about 72 MB per 10,000 leads, so about 29,000 leads fill the budget (fewer
  before vacuum). Past that, either old ledger rows get a rule of their own, or the database isn't free.
- Deleting frees space for reuse; the database's size rarely shrinks without `VACUUM FULL`.
- The job prints the database's size. Nothing alerts on it.

# 0013. How the reconciliation counts

- **Status:** accepted (Phase 13). Rule version `recon-2` in `@repo/reconciliation`
- **Date:** 2026-12-01

## Context

PLAN Phase 13 asks for every record to be accounted for, by click date, conversion action and destination, with
an unexplained gap of 0. A count that is right by construction would prove nothing, so the rules must allow the
gap to be something other than 0.

## Decisions

1. **One unit per hop.** A visit, a lead, a lead with a contact, a CRM change (HubSpot or Salesforce), then one conversion at one
   destination for the last three hops. A row answers "did it go on to the next step?". Units are never mixed
   inside a hop, so counts can be added and checked.
2. **Three buckets, one reason each:** passed, excluded by policy (with the rule version), lost or pending. No
   new table: `reconciliation_run` and `reconciliation_row` hold it.
3. **Unexplained means no recorded cause.** The evidence is the delivery ledger, the queued jobs and their
   recorded results, and the lead's own columns. A record is never put in a bucket by guessing. Examples: a
   sales stage change with no conversion and no job; "waiting" with no job that would move it; "accepted" with
   no send on record. A second check compares the database's own counts with the records looked at.
4. **Click date** is the click's time where it is known (the visit that carried the click ID, or `fbc`),
   otherwise the day the form was sent. Dates are cut in UTC unless asked otherwise.
5. **Immature** is per action: a click date younger than the action's assumed delay (lead 1 day, closed won 30).
6. **A repeat submission is explained, not lost** (a Phase 9 finding): one HubSpot contact, owned by the first
   lead.
7. **Platform status is the platform's word.** It is listed as it came; synthetic clicks can't be checked in an
   Ads screen.
8. **Salesforce changes count at the same hop** (`recon-2`). A row counts if it set `Status` on a Lead or
   `StageName` on an Opportunity (a `CREATE` counts too), or is a gap. It passes as the first change that made its
   conversion; later ones, and ones whose conversion a HubSpot change made, are `already_counted`. A skipped one
   carries the worker's recorded reason. A gap is lost (`salesforce_gap`), never assumed harmless. An unlinked row
   is dated by its commit time and appears only in an unscoped run. The stage settings (`SALESFORCE_*`) are needed
   to explain a change that was never queued; without them it is unexplained. `ops trace` doesn't walk Salesforce
   changes yet.

## Retention periods (decided 2026-12-01)

Phase 13.5's periods, first chosen while building, are **accepted**: heartbeats 30 days, reconciliation runs 180
days, visits without a lead 90 days, a lead's personal data 400 days. They are `RETENTION_DAYS` in
`apps/worker/src/ops/retention.ts`; `pnpm ops retention` deletes only with `--apply` (in `reconcile.yml`, once
`RETENTION_APPLY` is `true`).

## Consequences

- The report depends on pg-boss keeping finished jobs. The conversion and upsert queues keep them 90 days, so a
  range older than that would report old skipped changes as unexplained.
- Rows from before a queue existed, or written by hand, show as unexplained. That is intended. For a stage
  change the intake lost, `pnpm ops backfill` makes the missing job.
- Records are loaded into memory. Measured only at a few hundred leads; Phase 14's 50,000-event run must time
  it.

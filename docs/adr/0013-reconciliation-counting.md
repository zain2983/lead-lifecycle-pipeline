# 0013. How the reconciliation counts

- **Status:** accepted (Phase 13). Rule version `recon-4` in `@repo/reconciliation`
- **Date:** 2026-12-01

## Context

PLAN Phase 13 asks for every record to be accounted for, by click date, conversion action and destination, with
an unexplained gap of 0. A count that is right by construction would prove nothing, so the rules must allow the
gap to be something other than 0.

## Decisions

1. **One unit per hop.** A visit, a lead, a lead with a contact, a CRM change (HubSpot, Salesforce or
   GoHighLevel), then one conversion at one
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
   to explain a change that was never queued; without them it is unexplained. `ops trace` walks these changes as
   it does HubSpot's; their records in Salesforce aren't read.

9. **GoHighLevel changes count the same way** (`recon-4`, [ADR 0018](0018-gohighlevel.md)). Every stored
   opportunity event counts; contact events don't. A conversion passes once, whichever CRMs point at it. A skipped
   one carries the worker's reason: `own_change` and `not_a_sales_pipeline` are policy; an unlinked contact
   (`gohighlevel_contact_not_linked`) and a webhook that didn't say what changed (`gohighlevel_field_missing`)
   are lost. The settings (`GHL_*`) are needed to explain a change that was never queued. As for Salesforce, an
   unlinked row appears only in an unscoped run.

## Retention periods (decided 2026-12-01)

Phase 13.5's periods, first chosen while building, are **accepted**: heartbeats 30 days, reconciliation runs 180
days, a lead's personal data 400 days. Phase 14 changed and added to them ([ADR 0015](0015-retention.md), also
accepted): visits without a lead 30 days (90 with a click ID, at most 50,000 in all), finished queue jobs 40 days.
They are `RETENTION_DAYS` in `apps/worker/src/ops/retention.ts`; `pnpm ops retention` deletes only with `--apply`
(in `reconcile.yml`, once `RETENTION_APPLY` is `true`, which waits for live data).

## Consequences

- The report depends on pg-boss keeping finished jobs. The retention job deletes them after 40 days
  ([ADR 0015](0015-retention.md)), so a range older than that reports old skipped changes as unexplained.
- Rows from before a queue existed, or written by hand, show as unexplained. That is intended. For a stage
  change the intake lost, `pnpm ops backfill` makes the missing job.
- Records are loaded into memory. At 49,949 conversions (Phase 14) that failed on a query parameter limit;
  with chunked reads it takes about 5 s and 1.1 GB, or 0.75 GB in a 512 MB heap
  ([load test](../evidence/phase-14/load.md)).

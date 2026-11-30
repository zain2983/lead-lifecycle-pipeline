# Diagnostic queries

Read-only questions to ask the database when a number looks wrong. Each file says what it answers and how to
read it. They return IDs and counts, never names, emails or phones.

```sh
docker exec -i llp-postgres-1 psql -U app -d <database> < sql/diagnostics/06-click-capture-by-day.sql
```

Start with `pnpm ops reconcile`: it gives every record a reason. These queries are for looking closer.

## `EXPLAIN` and the indexes

`EXPLAIN (ANALYZE)` runs a query and shows how Postgres found the rows. A **sequential scan** reads the whole
table; an **index scan** jumps to the rows it needs.

Measured on 2026-12-01 on local Postgres 17 with about 200,000 synthetic leads, 800,000 CRM events, 190,000
conversions and 380,000 delivery states, in a transaction that is rolled back
(`docs/evidence/phase-13/explain.sh`; full output `docs/evidence/phase-13/05-explain.txt`). One run each, on a
laptop: read the shape of the plan more than the milliseconds.

| Query                                 | Before  | After   | What changed                                                     | Index added                       |
| ------------------------------------- | ------- | ------- | ---------------------------------------------------------------- | --------------------------------- |
| 01 leads without a contact            | 13.9 ms | 5.1 ms  | date filter uses the new index                                   | `lead_submitted_at_idx`           |
| 02 stage changes without a conversion | 74.6 ms | 2.7 ms  | sequential scan of `crm_event` → index scan, newest first        | `crm_event_occurred_at_idx`       |
| 03 conversions without a ledger row   | 65.9 ms | 28.6 ms | conversions found by date                                        | `conversion_event_event_time_idx` |
| 04 stuck deliveries                   | 1.2 ms  | 1.1 ms  | already uses `delivery_status_state_destination_idx`             | none                              |
| 05 send errors by day                 | 14.2 ms | 3.2 ms  | sequential scan of `delivery_attempt` → index scan               | `delivery_attempt_started_at_idx` |
| 06 click capture by day               | 10.6 ms | 10.2 ms | no real change: `lead (site_id, submitted_at)` already served it | none of its own                   |
| 07 consent by day                     | 16.8 ms | 7.4 ms  | measured with `consent_record (recorded_at)`                     | **not added**, see below          |
| 08 one person counted twice           | 40.8 ms | 19.8 ms | leads found by date                                              | `lead_submitted_at_idx`           |

Why 07 got no index: it is a look-closer query, run by hand, and 17 ms is fine. Every consent answer would pay
for the index on each insert. Add it if the query ever feeds an alert.

Query 03 still reads all of `delivery_status` to join it. At this size that costs less than a new index would
save; look again if the table grows tenfold.

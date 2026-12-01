# Phase 14.1: the 50,000-conversion load test

- **Date:** 2026-12-01. **Branch:** `phase/14-load`. **Machine:** Apple M2 Pro (10 CPUs, 16 GB), Node v26.5.0,
  Postgres 17.12 in Docker (`localhost:5433`, database `load`, 128 MB `shared_buffers`). The machine was shared
  with other work (load average 10 to 15 when the runs started), so timings vary between runs.
- **HubSpot, Meta and Google were mock servers on this machine. No request went to any of them, to Supabase or to
  any ad account, and no number here says how fast or reliable a platform is.** Traffic is synthetic.
- "50,000 events" means 50,000 conversion events, each routed to two destinations (about 100,000 ledger rows).

## What runs for real, and what is simulated

| Part                                                                    | In a load run                                                                                                                                              |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser, `/api/lead`, webhook receiver                                  | **Simulated** (`src/load/seed.ts`): the same rows and jobs, in the same transactions, with the real capture rules, `recordWebsiteLead` and `routeCrmEvent` |
| Queues, worker, handlers, HubSpot upsert, routing, ledger, status polls | Real: 4 processes running `startWorker` with the handlers built from the environment, pointed at the mocks by base URL                                     |
| HubSpot, Meta CAPI, Data Manager                                        | **Mock contract servers** (`src/load/mock-platforms.ts`)                                                                                                   |
| Reconciliation and trace                                                | The real commands, each in its own process under `/usr/bin/time`                                                                                           |

Two departures from the local worker's settings, both stated because they change throughput:

- **4 workers per queue in each process** (16 per queue). The local worker runs 1, which was not measured here.
- **Waiting jobs were made due early** (a retry's backoff, a status poll's delay), with a 1 s poll instead of
  10 s. Throughput is therefore what the pipeline can do when nothing makes it wait.

### The mock servers

One HTTP server per platform. Each request is checked against a strict schema of what our clients send
(`src/load/contracts.ts`; the payload builders' output passes, an extra or malformed field is refused), then
answered as the package's fake does, in the documented success shape. Injected, as shares of requests: 429 with
`Retry-After: 10` 1%, 503 0.5%, no answer 0.02% (half of them applied first), an unfixable 400 0.03%, and 1% of
Google ingests failing, partly failing or "too recent" in processing. The rates are invented to exercise every
path. The error shapes are our reading of the platforms' pages; the texts are ours.

## Run it

```sh
pnpm install && pnpm db:up && pnpm db:generate
# An empty, migrated database; the command refuses one that holds data, or that isn't on localhost.
docker exec llp-postgres-1 psql -U app -d postgres -c 'DROP DATABASE IF EXISTS load WITH (FORCE)' -c 'CREATE DATABASE load'
pnpm db:deploy && pnpm --filter @repo/queue migrate    # DATABASE_URL and DIRECT_URL name `load`
pnpm scenario load --events 50000 --seed 1             # about 20 minutes; files in tmp/load/
```

Full output of each run: [`run-1-summary.md`](run-1-summary.md) (commit `5c8380b`),
[`run-2-summary.md`](run-2-summary.md) (commit `2a74f44`), with the same numbers as JSON.

## Results

### Volume and time

|                                    | Run 1 (seed 1)  | Run 2 (seed 2)  |
| ---------------------------------- | --------------- | --------------- |
| Visits simulated / sessions stored | 35,488 / 27,631 | 35,377 / 27,602 |
| Leads                              | 24,256          | 24,120          |
| HubSpot changes                    | 31,465          | 31,481          |
| **Conversion events**              | **49,941**      | **49,949**      |
| Whole command                      | 1,405 s         | 1,128 s         |
| Contract violations at the mocks   | 0               | 0               |

The plan was 50,000 and 50,002 conversions. The shortfall is conversions not recorded because their job
dead-lettered, or waits behind one.

### Throughput by stage (count, per second of wall time)

| Stage                                           | Run 1                 | Run 2                  |
| ----------------------------------------------- | --------------------- | ---------------------- |
| Intake: visits and forms                        | 35,488 visits, 549/s  | 35,377 visits, 616/s   |
| Workers: contact upserts and website lead sends | 81,790 jobs, 224/s    | 81,300 jobs, 298/s     |
| Intake: HubSpot changes                         | 31,465 changes, 596/s | 31,481 changes, 889/s  |
| Workers: stage conversions, sends, status polls | 73,142 jobs, **83/s** | 73,364 jobs, **101/s** |

The last stage starts with about 31,000 jobs waiting on each conversion queue and is slowest while the backlog
is largest (run 2: about 4,000 jobs a minute at the start, 12,000 near the end). One cause was measured
([`fetch-cost.md`](fetch-cost.md)): a `key_strict_fifo` fetch gets slower with the backlog.

| Jobs waiting     | 100 | 1,000 | 5,000 | 10,000 | 30,000 | 60,000 |
| ---------------- | --- | ----- | ----- | ------ | ------ | ------ |
| Median fetch, ms | 1.2 | 1.7   | 4.5   | 7.3    | 21.5   | 234    |

pg-boss 12.40.0 picks each key's head job from all waiting jobs on every fetch, and warns past 10,000. At the
demo's volume the backlog stays tiny. A large backfill should go in slices of a few thousand jobs.

### Job time, completed jobs (p50 / p95, ms; last attempt)

| Queue and job                                 | Run 1     | Run 2     |
| --------------------------------------------- | --------- | --------- |
| `hubspot-upsert`                              | 79 / 171  | 66 / 151  |
| `conversion-google`, record a change and send | 304 / 955 | 258 / 625 |
| `conversion-google`, send                     | 134 / 303 | 107 / 236 |
| `conversion-google`, status poll              | 77 / 153  | 64 / 124  |
| `conversion-meta`, record a change and send   | 293 / 910 | 254 / 599 |
| `conversion-meta`, send                       | 122 / 245 | 99 / 194  |

### Failed attempts by error class

| Class                              | Run 1 | Run 2 | What happened next                                                            |
| ---------------------------------- | ----- | ----- | ----------------------------------------------------------------------------- |
| `rate_limited`                     | 535   | 512   | retried                                                                       |
| `transient` (503, or no answer)    | 283   | 259   | retried; a send with no answer is `unknown` in the ledger until one arrives   |
| `bad_data` (conversion queues)     | 31    | 66    | a HubSpot read: dead-lettered at once. A platform send: the row is `rejected` |
| `hubspot-upsert` errors (no class) | 125   | 148   | retried, the unfixable 400s too; all succeeded on a later try                 |

HubSpot 429s and 503s on reads are mostly absorbed inside the HubSpot client's own retries, so they don't show as
failed attempts. The mocks injected about 3,400 faults into HubSpot requests in each run.

### Dead-letter queues

| Queue                                                     | Run 1 | Run 2 |
| --------------------------------------------------------- | ----- | ----- |
| `conversion-google-dlq`                                   | 12    | 31    |
| `conversion-meta-dlq`                                     | 19    | 35    |
| `hubspot-upsert-dlq`                                      | 0     | 0     |
| Jobs held behind a failed job of the same contact or deal | 7     | 13    |

**Why:** every dead letter is an injected HubSpot 400 on a contact or deal read, classed `bad_data`, which is not
retried. `pnpm ops replay` is the way back; it was not run here.

### The ledger against what the mocks took

| Check                                                         | Run 1           | Run 2           |
| ------------------------------------------------------------- | --------------- | --------------- |
| Meta rows `accepted` = distinct events the mock stored        | 11,084 = 11,084 | 10,970 = 10,970 |
| Google events with a request ID = distinct transactions taken | 19,498 = 19,498 | 19,598 = 19,598 |
| Rows with two accepted attempts                               | 0               | 0               |
| Same event sent again (Meta / Google)                         | 1 / 71          | 2 / 70          |

Repeats are expected: a send that was applied but never answered is sent again under the same ID, and so is one
Google called "too recent".

### Reconciliation and trace at 50,000

**Run 1 found a failure.** Both commands exited 1 after about 2 and 5 s:
`P2029: The query parameter limit supported by your database is exceeded` (an `IN` list passed Postgres's
32,767 parameters). The month test had only reached hundreds of leads.

Fixed in `packages/reconciliation`: reads go in chunks of 5,000, and JSON no rule reads (platform answers,
routing decisions, job payloads and outputs) is not held. A regression test with 33,000 visits fails on the old
code with the same error.

| Command                                             | Data  | Time           | Peak memory     | Unexplained gap |
| --------------------------------------------------- | ----- | -------------- | --------------- | --------------- |
| `ops reconcile`, before                             | run 1 | failed (2.1 s) | n/a             | n/a             |
| `ops reconcile`, after                              | run 1 | 5.1 to 5.2 s   | 1.09 GB         | 0               |
| the same, `--max-old-space-size=512`                | run 1 | 6.3 to 6.8 s   | 0.70 to 0.75 GB | 0               |
| `ops reconcile`, after (inside the run)             | run 2 | 5.3 s          | 0.97 GB         | 0               |
| `ops trace --sample 10`, after                      | run 1 | 5.3 to 8.4 s   | 0.86 to 1.11 GB | n/a             |
| `ops trace --sample 10 --read-crm` (inside the run) | run 2 | 4.6 s          | 1.03 GB         | n/a             |

Records are still loaded into memory; that is enough at this size, so no SQL aggregation was written. The range
was 6 click dates holding all the data.

Outputs: [`run-1-reconcile.md`](run-1-reconcile.md), [`run-2-reconcile.md`](run-2-reconcile.md),
[`run-1-trace.md`](run-1-trace.md), [`run-2-trace.md`](run-2-trace.md). Run 1's two were made after the fix, on
the database the run left. Its trace had no HubSpot to read and no Google action IDs, so those columns show `?`.
In run 2's trace, sample 1 fails "appears once": a person who sent the form twice makes two website `lead`
conversions that reach the platform (a Phase 13 finding, still open).

## Database size

| MB                  | Run 1 | Run 2 |
| ------------------- | ----- | ----- |
| Empty, migrated     | 9.8   | 9.8   |
| After the run       | 371.0 | 372.6 |
| After `VACUUM FULL` | 294.6 | 294.7 |

Per table, run 2 (MB as left / after `VACUUM FULL`):

| Table                 | Rows    | As left | Compacted |
| --------------------- | ------- | ------- | --------- |
| `pgboss.job`          | 154,743 | 161.8   | 105.9     |
| `delivery_attempt`    | 51,384  | 48.8    | 47.2      |
| `conversion_event`    | 49,949  | 37.5    | 33.9      |
| `identifier`          | 96,480  | 30.2    | 26.4      |
| `lead`                | 24,120  | 20.8    | 16.3      |
| `delivery_status`     | 99,870  | 16.4    | 13.1      |
| `crm_event`           | 31,481  | 16.1    | 14.0      |
| `consent_record`      | 51,722  | 11.3    | 10.2      |
| `attribution_session` | 27,602  | 10.7    | 10.0      |
| `delivery_check`      | 19,963  | 9.2     | 8.4       |

## Retention and the 250 MB budget

The rules ([ADR 0015](../../adr/0015-retention.md)) applied to run 2's data ([`retention.md`](retention.md)):

| Database, compacted                                       | MB  |
| --------------------------------------------------------- | --- |
| As the run left it                                        | 294 |
| 41 days later (154,598 finished jobs deleted)             | 188 |
| 91 days later (clicked visits without a lead deleted too) | 184 |

### Projected size per 10,000 leads

At this run's shape (2.07 conversions, 1.3 HubSpot changes and 1.47 simulated visits a lead), compacted:

| Part                                                                                 | MB per 10,000 leads      | Bounded by                                     |
| ------------------------------------------------------------------------------------ | ------------------------ | ---------------------------------------------- |
| Rows kept (ledger, conversions, leads, hashes, CRM events, their visits and consent) | **about 72**             | nothing: they grow with leads                  |
| Queue jobs, while younger than 40 days                                               | about 44                 | the 40-day rule                                |
| Visits without a lead, with their banner rows (about 0.6 kB each)                    | about 3 per 5,000 visits | 30 or 90 days, and 50,000 visits (about 30 MB) |

As left by a run, before any vacuum, everything together was about **150 MB per 10,000 leads**, 26% above the
compacted size.

**What that means for 250 MB** (arithmetic on the numbers above, not a run): with the 10 MB empty database and a
full 30 MB of visits, about 210 MB is left. That holds about **29,000 leads** older than 40 days, or about
18,000 if all arrived within 40 days, compacted; take about a quarter off for space not yet reused. At the
default cap of 20 live leads a day (7,300 a year, about 53 MB), the budget lasts about three years.
**Retention alone does not hold 250 MB for ever:** the kept rows have no rule. And nothing is deleted until the
repository variable `RETENTION_APPLY` is `true`.

## What this didn't measure

- **A real platform's limits, which would set the pace.** Each run made about 226,000 HubSpot requests outside
  the test's own writes (about 9 a lead). At the 100 per 10 s the client's notes give for the lowest tier, that
  is over 6 hours, against 20 minutes here.
- **The HubSpot rate limiter does nothing across jobs** (read in the code, and the mocks did not enforce a
  limit): `clientFor` makes a new client, with an empty window, for every call.
- **No client reads `Retry-After`.** Retries follow the queue's backoff, which the run skipped.
- The local worker's own concurrency (1 per queue), the hosted database, the poolers, Vercel and the sweeper
  at this volume.
- Salesforce changes, triage, approvals and corrections.

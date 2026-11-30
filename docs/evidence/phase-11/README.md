# Phase 11: full reliability

- **Date:** 2026-11-30. **Branch:** `phase/11-12`. **Machine:** macOS, local Node, Postgres 17 in `llp-postgres-1`,
  database `phase11` on `localhost:5433`.
- **No request was made to HubSpot, Meta or Google.** Every send, status check and error below came from an
  in-process fake and is not a platform response. Outside traffic: public documentation pages.
- **Result:** the chaos suite passes. [ADR 0002](../../adr/0002-queue-and-db.md#phase-11-what-the-chaos-suite-showed-2026-11-30)
  says what it showed.

| File                          | What it shows                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `01-tests-sweep-load.txt`     | PLAN 11.1: 180 jobs on `conversion-google`, `conversion-meta` and `hubspot-upsert`, 9 held by a dead process; one sweep |
| `02-tests-sweep-load-900.txt` | The same with 900 jobs (`TEST_SWEEP_LOAD_CONTACTS=300`)                                                                 |
| `03-tests-error-classes.txt`  | PLAN 11.2: the HubSpot, Meta and Google classifiers, and what each class does to a row and a job                        |
| `04-tests-chaos.txt`          | PLAN 11.3: out-of-order changes, a SIGKILLed worker process, timeouts, 500 then success, double replay, redeliver       |
| `05-tests-backfill.txt`       | PLAN 11.4: `ops backfill`, and the dead-letter list the console reads                                                   |
| `06-tests-console.txt`        | The read-only pages and the passcode in front of them                                                                   |

```sh
pnpm install && pnpm db:generate && pnpm db:deploy
pnpm --filter @repo/delivery exec vitest run sweep-load chaos error-classes backfill --reporter=verbose --silent=false
```

Local paths are shortened to `<repo>`.

## What the numbers are, and aren't

- The sweep's `hubspot-upsert` handler is a **stand-in**: the real one arrives with Phase 9. The conversion handlers
  are the real ones.
- HubSpot's client limiter (50 requests per 10 s) is lifted in the load test, so its rate measures Postgres, pg-boss
  and the handlers on one idle-to-busy laptop, with fakes answering in microseconds. It is not a production rate.
- The load test's time limit is 5 s and the chaos suite's 4 s (really 120 s), with immediate retries (really 30 s,
  doubling).

## Where the error classes come from

| Destination | Pages (read 2026-11-30)                                                                                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HubSpot     | [error handling](https://developers.hubspot.com/docs/api-reference/error-handling), [usage guidelines](https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines)                              |
| Meta        | [Graph errors](https://developers.facebook.com/docs/graph-api/guides/error-handling), [rate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting)                                           |
| Google      | [request errors](https://developers.google.com/data-manager/api/devguides/concepts/understand-errors), [processing reasons](https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve) |

**UNVERIFIED:**

- HubSpot's 409 as `duplicate`: the error-handling page names no conflict status.
- Meta's tables are the Graph API's in general; which codes the Conversions API's events edge returns is unknown
  until a request is made. Code 100 with subcode 33 as `config` comes from another product's table
  ([Messenger error codes](https://developers.facebook.com/documentation/business-messaging/messenger-platform/error-codes)).
- Every mapping from a platform's code to our class is **our reading**. The pages say what an error means, not what
  we should do with it, except where Google's page says what to retry.

## Blocked on Zain

Nothing new. The live checks of Phase 10 (accounts, test events, an ingest) would also show the first real error
shapes; compare them with the classifiers then.

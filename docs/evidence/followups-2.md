# Follow-ups 2: the HubSpot budget, one read per stage change, and four smaller items

- **Date:** 2026-12-01. **Branch:** `fix/followups-2`, from `b37bfd6` (PR #33). **Machine:** Apple M2 Pro (10 CPUs,
  16 GB), Node v26.5.0, Postgres 17 in Docker on `localhost:5433` (databases `followups2` and, for the load runs,
  `followups2_load`). Sim stayed stopped. Nothing was pushed.
- **No call was made to HubSpot, Salesforce, Meta, Google, Microsoft or TikTok, Slack or Better Stack.** Platforms
  are in-process fakes in tests and **mock servers on this machine** in load runs; nothing they answer is a platform
  response, and no number here says what a platform would do. The browser tests load Cloudflare's Turnstile with its
  dummy keys. All data is synthetic.

## The load runs

All are 5,000 planned conversions with seed 3 and the mocks' default fault rates (1% of requests answered 429, plus
503s, timeouts and unfixable 400s). Google and Meta are configured; Microsoft and TikTok aren't.

| Run    | Code                   | Command: `pnpm scenario load --events 5000 --seed 3` plus                                           |
| ------ | ---------------------- | --------------------------------------------------------------------------------------------------- |
| before | `b37bfd6`              | nothing: 4 processes × 4, no limiter that worked, 429s asking for 10 s                              |
| after  | `6d02534` (items 1, 2) | nothing: 4 processes × 4, each with a budget of 1000 a second (never reached), 429s asking for 10 s |
| budget | `4c13ba9`              | `--workers 1 --concurrency 4 --hubspot-budget 40/1000 --retry-after 2`: one process, so one limiter |

## Item 1: one budget per account and process, and `Retry-After`

The mock HubSpot times every request as it **arrives** (the harness's own set-up and sales writes aside).

| Budget run, commit `4c13ba9`                             | Value                                               |
| -------------------------------------------------------- | --------------------------------------------------- |
| Configured budget                                        | 40 in 1 s                                           |
| Requests                                                 | 10,961                                              |
| **Most requests in any 1 s (sliding)**                   | **40**                                              |
| Most requests in any 10 s (sliding)                      | 400                                                 |
| 429 answers, each asking for 2 s                         | 103                                                 |
| Requests arriving during an asked wait (after 250 ms)    | 0                                                   |
| Conversions recorded / unexplained gap / rows sent twice | 5,000 / 0 / 0                                       |
| Whole command                                            | 505 s (against 372 s unthrottled in four processes) |

An earlier run of the same command on `6d02534` gave 10,964 requests, at most 40 in any 1 s and 400 in any 10 s,
103 429s and 0 requests during an asked wait.

What this does not show:

- **Several processes.** The budget is per process. The "after" run's four processes each blocked only themselves
  after a 429 (9,643 requests arrived while some process's wait was running). An account's budget has to be divided
  between the web instances, the local worker and the sweeper.
- **The harness skips queue delays.** It makes waiting retries due at once, so the queue-level part of `Retry-After`
  isn't exercised by a load run. `queue/test/retry-after.test.ts` shows it on real Postgres: a failed job's retry is
  moved to no sooner than the wait asked, still holds its contact, and is dead-lettered when no retry is left.
- `Retry-After` parsing and each client reading it: `core/test/retry-after.test.ts`, `crm-hubspot/test/limiter.test.ts`
  and each destination's `client.test.ts` (seconds and HTTP dates; the class stays `rate_limited`).

In the "after" run the whole command took 372 s against 245 s before: a 429 now holds its process for the 10 s it
asks, where before the client retried after a fraction of a second.

## Item 2: one HubSpot read per stage change

Requests to the mock HubSpot, without the harness's own writes (`contact.update`, `deal.create`, `property.*`):

| Route                         | before (`b37bfd6`) | after (`6d02534`) |
| ----------------------------- | ------------------ | ----------------- |
| `contact.read`                | 32,089             | 5,444             |
| `deal.read`                   | 2,797              | 700               |
| `contact.batch_read` (upsert) | 2,462              | 2,467             |
| `contact.batch_upsert`        | 2,339              | 2,326             |
| `token`                       | 12                 | 12                |
| **Total**                     | **39,699**         | **10,949**        |
| Leads                         | 2,468              | 2,468             |
| **Requests per lead**         | **16.09**          | **4.44**          |
| Deal reads per deal change    | 4.08 (2,797 / 685) | 1.02 (700 / 685)  |

Both runs: unexplained gap 0, no row with two accepted sends, no contract violation. Conversions recorded: 5,001
before, 4,993 after (injected unfixable 400s dead-letter different jobs; after the change one such `conversion-record`
job holds its change for every destination). Every Microsoft and TikTok row ended
`not_sent_policy: destination_not_configured`; the "after" run has no job on either queue.

By arithmetic only, at the default budget (50 in 10 s) one process would need about 2.2 hours for the first total
and 37 minutes for the second.

Tests: `delivery/test/fan-out.test.ts` (one read for all destinations; none for an unconfigured one; click values
only; read again after a day and after `ops redeliver`; removed by a privacy deletion, including a late write).

## Item 3: trace, "appears once"

**An ordinary repeat submission no longer failed it.** In the "before" database 119 people sent the form twice, and
for no destination did both submissions reach it. The new `worker/test/trace.test.ts` run against the previous
`trace.ts` passed 4 of 6: it failed a pair whose refused first submission had been reopened and was waiting to be
routed again, and passed a pair whose second one was partly accepted. Trace and routing now share one rule
(`hasReachedDestination`); 6 of 6 pass.

## Items 4 to 6

| #   | What changed                                                                                             | Shown by                                                                      |
| --- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 4   | `ops trace` walks Salesforce changes: stage and time of a conversion, and stage changes that made none   | `worker/test/salesforce.test.ts` (fake event bus; no Salesforce org)          |
| 5   | Overview, `/status`, README and the conversions case study say four destinations are built, none sent to | `web/test/destinations-note.test.ts`                                          |
| 6   | The generator's `msclkid` carries `synthetic-msclkid-`; `SYNTHETIC_VERSION` 4 and a new golden hash      | `synthetic/test/synthetic.test.ts`, `delivery/test/more-destinations.test.ts` |

Item 5's wording: "Google and Meta have test-level checks" means the safeguards in their clients (`validateOnly`
before an ingest, a test event code on every request), **run against fakes only**. No platform has checked anything.

Item 6: the generator has no TikTok channel, so it makes no `ttclid`; the month simulator's already carry the prefix.
The evals' tests passed without a change. Seeded HubSpot contacts keep their old values until `hs:seed` runs again.

## How it was checked

`pnpm lint`, `pnpm typecheck`, `pnpm turbo run test --force --concurrency=2`, `pnpm secrets:check` and `pnpm e2e`.
Lint, type-check and the tests passed before each item's commit. Last run, uncached, on `4c13ba9`: all 21 test tasks
passed (1,098 tests; 3 worker tests skipped, which need a live Sim), the secrets check found nothing and the 19
browser tests passed.

## Unverified

- Any platform's real `Retry-After`, rate limit or error. HubSpot documents none for a 429.
- The new migration on the hosted database, and the new queue under the deployed web app and sweeper.
- A budget shared between processes.
- The 50,000-conversion run was not repeated; `docs/evidence/phase-14/load.md` describes the code before this branch.

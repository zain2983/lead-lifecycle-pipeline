# 0002. Queue and database: pg-boss in the app's Postgres

- **Status:** accepted (queue core built in Phase 4, reliability in Phase 11, verified locally; the hosted re-runs
  are listed under "Not yet verified")
- **Date:** 2026-11-27, updated 2026-11-29 (Phase 4) and 2026-11-30 (Phase 11)
- **Versions:** pg-boss 12.40.0 (schema 48), Prisma 7.10.1 with `@prisma/adapter-pg`, pg 8.23.1,
  `@vercel/functions` 3.11.4, Next.js 16.4.6, PostgreSQL 17, PgBouncer 1.26.1
- **Evidence:** [`docs/evidence/spike-a/`](../evidence/spike-a/README.md),
  [`docs/evidence/phase-4/`](../evidence/phase-4/README.md),
  [`docs/evidence/phase-11/`](../evidence/phase-11/README.md)

## Context

The pipeline needs a durable queue with retries, dead-letter queues, idempotent enqueue and per-contact ordering. It
must cost $0, and it runs in three places: Vercel functions (short-lived, behind a transaction pooler), a GitHub
Actions sweeper scheduled every 10 minutes, and a local worker on a laptop that is often off. (Measured later:
GitHub ran that schedule a median of 7 hours apart (shortest 54 minutes, longest 21 hours; 31 scheduled runs, 29
November to 8 December 2026). A queued send on the hosted demo can wait that long. [ADR 0024](0024-sweep-dispatch.md)
adds a database job that asks for a run every 10 minutes; it works only once its token is in Supabase Vault, and
until then the above still applies.)

## Decision

**pg-boss 12 in the same Postgres as the app, in the `pgboss` schema.** Enqueue happens in the same
transaction as the app's own writes, so an event is never recorded without its job, or the other way round.
`packages/queue` wraps it:

- `createBoss({ mode, connectionString | pool })` with three run modes (below).
- `prismaTxDb(tx)` runs a pg-boss call inside a Prisma interactive transaction. It wraps pg-boss's
  `fromPrisma` and refuses the root client, which would auto-commit the job on its own.
- `drainQueues()` (for `after()`) and `sweepOnce()` (for the sweeper) are built on pg-boss's own `drain()`
  and `supervise()`.
- `pnpm --filter @repo/queue migrate` is the only thing that creates or upgrades the pg-boss schema. It runs
  pg-boss's CLI, `pg-boss migrate`, with `DIRECT_URL` passed in `PGBOSS_DATABASE_URL`, so the URL never
  appears in argv. No runtime instance migrates (`migrate: false` everywhere). A schema older than the
  installed pg-boss makes `start()` throw instead of being upgraded from inside a request.

### Run modes

| Mode      | Where                                                | pg-boss options                                                                                           | Pool                                                                                                                                                 |
| --------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vercel`  | API routes, `after()`, `ops queues` and `ops replay` | `migrate:false, supervise:false, schedule:false, max:2, registerInstance:false`                           | Web: one instance per invocation on a module-scoped `pg.Pool` (max 2) passed as `db` and wrapped with `attachDatabasePool`. CLIs: pg-boss's own pool |
| `worker`  | `pnpm --filter @repo/worker start`                   | `migrate:false, supervise:true, schedule:true, useListenNotify:true, max:5`, registered as `worker`       | pg-boss's own pool plus its LISTEN connection                                                                                                        |
| `sweeper` | `pnpm ops sweep --once` on Actions                   | `migrate:false, supervise:true, schedule:false, registerInstance:false, max:3`; calls `supervise()` first | pg-boss's own pool, closed by `stop()`                                                                                                               |

`registerInstance: false` follows pg-boss's docs for short-lived processes. The sweeper's own background
supervisor would first fire after 60 s, so the sweep calls `supervise()` explicitly, as pg-boss's `drain()`
docs advise for deployments that scale to zero.

### Connection matrix (Supabase Free)

Hosted URL shape: `postgresql://<user>:<password>@<pooler-host>:<6543 or 5432>/postgres?sslmode=verify-full`.

| Runtime           | Prisma                                                                                         | pg-boss                                             | Why                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Vercel function   | `DATABASE_URL` = transaction pooler `:6543`, through `new PrismaPg(pool)` on our own `pg.Pool` | same URL, `vercel` mode on our own pool             | Serverless needs the transaction pooler. Both pools are ours, so both can be wrapped with `attachDatabasePool` |
| Local worker      | `DATABASE_URL` (transaction pooler) is fine                                                    | **`DIRECT_URL` = session pooler `:5432`**           | LISTEN/NOTIFY needs a session-pinned connection. Through a transaction pooler it fails **silently** (below)    |
| Sweeper (Actions) | `DATABASE_URL` (transaction pooler)                                                            | `DIRECT_URL`, `sweeper` mode                        | pg-boss needs no LISTEN; the session pooler is for CLIs and migrations. Prisma stays off its 15 connections    |
| `migrate.yml`, CI | `prisma migrate deploy` on `DIRECT_URL`                                                        | `pnpm --filter @repo/queue migrate` on `DIRECT_URL` | Migrations on the session pooler                                                                               |

- Every Supabase URL ends in `?sslmode=verify-full`, in every row of this matrix. The code refuses one without it
  and verifies the server against the bundled Supabase CA ([ADR 0007](0007-tls-to-supabase.md)). Local and CI URLs
  have no SSL parameter.
- Never use `db.<ref>.supabase.co`. It's IPv6-only, and Actions runners are IPv4.
- Prisma manages only `public`. pg-boss owns `pgboss`. Never run `prisma db pull`.
- Don't add `?pgbouncer=true`, and never set PrismaPg's `statementNameGenerator` on a transaction pooler
  (see the pooler results below).

### `attachDatabasePool`: what it does and where it applies

Read from the `@vercel/functions` 3.11.4 source, `db-connections/index.js`:

- It duck-types a pg pool (`pool.on` plus `idleTimeoutMillis` in `pool.options`; pg-pool always sets
  `idleTimeoutMillis`, default 10 s). It wraps `pool.connect` to remember which request checked each client
  out. On every `release` it calls that request's `waitUntil()` with a promise that resolves after
  `idleTimeoutMillis + 100 ms`, capped at the function's deadline minus 1 s. The instance stays alive until
  pg-pool has closed the idle clients, instead of being suspended while still holding them.
- It is only active when `VERCEL_URL` and `VERCEL_REGION` are set. Elsewhere it only wraps `connect`.
- **It needs a pool you can reach.** `new PrismaPg({ connectionString })` creates its pool lazily inside
  `connect()` and never exposes it. So `createPgPool()` makes the pool, the route attaches it, and
  `createPrismaClient(pool)` hands it to PrismaPg. PrismaPg checks `instanceof pg.Pool`, which only works
  when there is one copy of `pg`. There is: pg 8.23.1, shared by adapter-pg, pg-boss and `@repo/db`.
- **pg-boss's own pool is private** (created in `start()`, ended in `stop()`). Two options:
  - A pg-boss instance per invocation on its own pool needs no attach: `stop()` ends the pool, so nothing
    is left idle. But every invocation opens new connections.
  - The route uses a module-scoped pool passed as pg-boss's `db` (`createBoss({ mode: "vercel", pool })`,
    which wraps `pool.query`) and attaches it. A pg-boss instance per invocation on that pool costs no
    connections and leaves no timers after `stop()`. Measured locally: start 27–33 ms cold, 3–20 ms warm.
    The custom `db` has no `listen` or `beginTransaction`, which `vercel` mode doesn't use.

## Why not BullMQ on a hosted Redis free tier

The arithmetic is from `research/free-stack.md` §3.1. BullMQ 6.7.10's worker defaults are `drainDelay` 5 s,
`stalledInterval` 30 s and `lockDuration` 30 s. An idle worker blocks on a marker key, times out and asks
again:

- One idle worker, one queue: 86,400 s ÷ 5 s = **17,280 commands a day ≈ 518,400 per 30 days**. The free
  tier we priced allows **500,000 commands a month**, so it's over budget with zero traffic.
- The stalled-job check every 30 s adds 2,880 a day ≈ 86,400 a month per worker.
- Two workers (triage and conversions): **≈ 1.2 million commands a month at zero traffic**, plus about
  10–20 per job.
- Tuning helps (`drainDelay: 300`, `stalledInterval: 300000` ≈ 17,000 a month per worker). But it fights
  the defaults, slows stalled-job recovery to 5 minutes, and still needs an always-on host, and no free one
  exists without a card.

pg-boss adds no service, no bill and no new failure domain. The queue lives in the database the app already
has, and enqueue is transactional with the app's writes. What it costs: lower throughput than Redis
(irrelevant at demo scale), and someone must run its maintenance. Here that is the sweeper plus the worker.

**When I'd switch:** sustained throughput beyond what one Postgres should carry, or jobs that need
sub-second fan-out to many consumers. The first fallback is BullMQ's PostgreSQL backend (same API).

## Spike results (local, 2026-11-27)

| Claim                                                     | Result                                                                                                                                                                                      | Evidence                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Enqueue inside a Prisma interactive transaction           | Rollback leaves no job and no app row. Commit leaves exactly one. The job isn't visible outside the transaction until commit                                                                | `queue-tests.txt`, `test/prisma-tx.test.ts`                          |
| Deterministic job id dedupes                              | Second `send` with the same id returns `null`, one job. **The transaction's other writes still commit**, so app rows need their own unique key (the planned `webhook_events.dedupe_key`)    | same; `after-drain.txt` step 4 (heartbeat 29 written, no second job) |
| `after()` drain on `next start --port 3101`               | 202 returned; job `completed` by `after()` ~40 ms after enqueue; 5 concurrent POSTs each completed exactly once (drain counts 1+2+1+0+1 = 5); route is a 404 unless `SPIKE_ROUTES=1`        | `after-drain.txt`                                                    |
| A killed process's job is recovered by `ops sweep --once` | SIGKILLed holder (exit 137); job stays `active` past its 5 s expiry; the sweep's `supervise()` moved it to `retry`, the drain completed it (`retry_count` 1, `handledBy: sweeper`) in 47 ms | `kill-test.txt`, `test/sweep.test.ts`                                |
| `pg-boss migrate`                                         | Creates schema 48 on an empty database, no-op on the second run, `doctor` reports no drift. Also works through PgBouncer transaction mode                                                   | `migrate.txt`, `pooler-cli.txt`                                      |

### Through PgBouncer 1.26.1, transaction mode (`127.0.0.1:6433`)

| Check                                                                        | Direct     | `max_prepared_statements=0`                                  | `=200` (PgBouncer default)       |
| ---------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------ | -------------------------------- |
| pg, unnamed parameterised queries (PrismaPg's default)                       | ok         | ok                                                           | ok                               |
| pg, **named** prepared statements (what `statementNameGenerator` turns on)   | ok         | **`42P05 prepared statement "spike_stmt_0" already exists`** | ok                               |
| Prisma (adapter-pg) queries                                                  | ok         | ok                                                           | ok                               |
| pg-boss `vercel` mode: start, createQueue, send, fetch, complete             | ok         | ok                                                           | ok                               |
| Prisma transaction + `prismaTxDb` commit and rollback                        | ok         | ok                                                           | ok                               |
| pg-boss `supervise()` (advisory transaction locks, multi-statement SQL)      | ok         | ok                                                           | ok                               |
| **LISTEN/NOTIFY**: send-to-handler latency, notify queue, 30 s backstop poll | **0.01 s** | **28.5 s and 9.5 s, no warning**                             | **28.5 s and 9.5 s, no warning** |
| `?pgbouncer=true`                                                            | n/a        | no difference to any row                                     | no difference to any row         |

- **`?pgbouncer=true` doesn't matter with adapter-pg.** It's a flag for Prisma's old Rust query engine.
  node-postgres ignores the unknown URL parameter and doesn't send it as a startup parameter: PgBouncer,
  which rejects startup parameters it doesn't know, accepted every connection. PrismaPg already uses unnamed
  statements unless you set `statementNameGenerator`.
- **LISTEN through a transaction pooler degrades without a signal.** `LISTEN` succeeds, the server
  connection goes back to the pool, and notifications reach the listener only when one of its later queries
  happens to land on that server connection (its 10 s heartbeat), or not at all. pg-boss emitted no
  `listen_notify_unavailable` warning. Polling still delivers every job, so nothing is lost; only latency
  suffers. Hence the local worker's pg-boss goes on the session pooler.

## Phase 4: the queues (2026-11-29)

All of them are defined in `packages/queue/src/queues.ts`. The web intake, the worker and the sweeper call
`ensureQueues`, which creates what is missing and calls `updateQueue` for changed options. pg-boss can't change a
queue's policy or partitioning, so that throws `QueueDefinitionError` before anything is updated. The fix is
`pnpm --filter @repo/queue reset-local` in a local database (it deletes the mismatched queues **and their jobs**,
and refuses any host but localhost), and a migration step in a hosted one. Changed options apply to jobs sent
afterwards.

| Queue                                  | Fed from       | Consumed by        | `expireInSeconds` | Heartbeat | Waiting / failed jobs kept | After a dead-letter |
| -------------------------------------- | -------------- | ------------------ | ----------------- | --------- | -------------------------- | ------------------- |
| `triage`                               | Phase 3 intake | local worker only  | 600               | 90 s      | 90 days / 7 days           | release             |
| `conversion-google`, `conversion-meta` | Phase 10       | worker and sweeper | 120               | none      | 90 days / 90 days          | hold                |
| `hubspot-upsert`                       | Phase 9        | worker and sweeper | 120               | none      | 90 days / 90 days          | hold                |

- Each has `key_strict_fifo` keyed `portalId:contactId`, `retryLimit` 8, `retryDelay` 30 with exponential backoff
  capped at 3600 s (about 2 to 3 hours of waiting before the dead-letter), `notify`, and its own dead-letter queue
  `<name>-dlq`.
- Since Phase 14 the retention job deletes completed and cancelled jobs after 40 days; failed ones keep the
  queue's time ([ADR 0015](0015-retention.md)).
- A dead-letter queue is `standard`, has no dead-letter queue of its own, and keeps jobs 90 days.
- No app queue is drained by `after()`: each calls Sim or an outside API. The webhook route has the hook
  (`apps/web/lib/after-drain.ts`) and schedules nothing until a definition says `drainableAfterResponse`.
- Until Phase 10 no handler existed for `conversion-*`, and the router only logged the queues a stage change would
  use. `hubspot-upsert` has no handler yet.

Phase 10 feeds the conversion queues. A webhook batch inserts its conversion jobs with one `insert` per queue (200
single sends didn't fit HubSpot's 5 s). A deal event is keyed `portal:deal:<id>`, since it names no contact; the
worker resolves the contact. Follow-ups (a status poll, a send that must wait) are delayed jobs with a key of their
own (`poll:<requestId>`, `wait:<eventId>`), so they hold no contact's later jobs.

### `key_strict_fifo` after a dead-lettered event: decided per queue

Verified on pg-boss 12.40.0 (`test/fifo-dead-letter.test.ts`, `test/dead-letter.test.ts`). When a job runs out of
retries, pg-boss copies it to the dead-letter queue and the original stays `failed`, **holding its contact's key**
until it is retried or deleted. `retry` holds the key too.

- **Release on `triage`:** each run re-reads the contact's current state. `releaseDeadLettered()` deletes the
  failed original, only when a dead-letter copy holds its payload. The worker runs it every 15 s and the sweeper
  after its maintenance.
- **Hold on `conversion-*` and `hubspot-upsert`:** order changes what the other side receives. The contact waits
  for `pnpm ops replay`. A hold would end silently when pg-boss deletes the failed job (default 7 days) or the
  jobs waiting behind it (default 14 days), so both are 90 days. It still ends there.
- **Alert:** `pnpm ops queues` lists blocked keys, and a sweep prints a GitHub `::warning` for any key held
  longer than 10 minutes. Nothing pushes a message yet.

### Replay

pg-boss's `redrive()` gives a job a new id and creation time, and on a held queue leaves it behind the failed
original. `pnpm ops replay` instead:

- **original still failed:** `retry()`. Same id, `created_on`, payload and position; one more attempt.
- **original released:** `send()` with the original id, payload and key, and a full set of retries. `created_on`
  can't be set through `send()`, so the row is new and joins the back of its contact's queue.

The dead-letter copy is deleted in the same transaction.

### A portal with no install: skip, don't dead-letter

The triage job completes with `{outcome: "skipped", reason: "no_install"}` and one log line. A retry can't fix it,
and a dead-letter would put noise in the queue an operator must act on. The cost: a completed job isn't replayable,
so after an install the contact needs a new event. A refused or unanswered token refresh on a stored install still
fails and retries.

### Settings for a worker far from the database

A round trip from the Mac to the hosted database is about 0.4 s (opening a connection 1.6 s; `supervise()`
2.2 to 6.3 s, against 10 to 24 ms locally).

| Setting                          | Value                          | Why                                                                                        |
| -------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------ |
| `triage` `heartbeatSeconds`      | 90, touched every 20 s         | Several touches can be lost to dropped connections before a live job is taken away         |
| `triage` `expireInSeconds`       | 600                            | Ceiling for one attempt (Phase 5 waits for a Sim run); a dead worker is found by heartbeat |
| Maintenance cadence              | pg-boss's 60 s                 | A `supervise()` of a few seconds once a minute is cheap enough                             |
| Poll behind LISTEN               | 10 s (default 30)              | Retries, released and replayed jobs send no notification                                   |
| After each job                   | `notifyWorker()`               | Otherwise one job per poll: a backlog drained at 6 a minute                                |
| Release pass                     | every 15 s                     | One `getBlockedKeys` query when nothing is blocked                                         |
| Prisma transaction (lead upsert) | `timeout` 20 s, `maxWait` 10 s | The defaults (5 s, 2 s) are close to what its statements take at 0.4 s each                |
| Graceful stop                    | 30 s                           | Longer jobs are failed by pg-boss and retried                                              |

- **Connections:** `boss.start()` is wrapped in the same connect retry as `createPgPool` (pg-boss's pools don't
  use ours). On a `listen_notify_unavailable` warning the worker restarts pg-boss after 5 s, 30 s, 2 min and
  10 min, then stays on polling.
- **Session pooler (15 connections):** worker 5 + LISTEN 1, sweeper 3, operator CLI 2, so 11 at once
  (`pools.ts`). `migrate.yml` uses the rest; the pg-boss and Prisma CLIs have no connect retry, so it may need a
  re-run.

## Phase 11: what the chaos suite showed (2026-11-30)

Real Postgres and pg-boss, the app's queue definitions (with immediate retries and a 4 s time limit), the real
handlers and ledger, and **fake** destinations. [Evidence](../evidence/phase-11/README.md).

### Error classes decide what is retried

Each failed call gets one class from its destination's classifier. Only the class decides:

| Class                                        | What happens to a send                                               | What happens to a HubSpot read in a conversion job |
| -------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------- |
| `rate_limited`, `transient`                  | the queue retries (about 2 to 3 hours), then the dead letter         | the same                                           |
| `retry_later`                                | a delayed job 6 hours on, at most 8 times, then `rejected`           | the queue's retries                                |
| `duplicate`                                  | the row is `duplicate`                                               | dead letter at once                                |
| `bad_data`, `config`, `auth`, `unclassified` | the row is `rejected` (or stays `unknown`, below); the job completes | dead letter at once, no retries spent              |

- This changes Phase 10: `auth` and `config` were retried with the rest. They now end the row, and
  `pnpm ops redeliver` sends it again after the fix.
- A dead letter without retries uses pg-boss's per-job settlement (`perJobResults`, status `deadletter`). Every
  consumer registers through `workQueue`, so the worker and the sweeper behave alike. On a `hold` queue the contact
  waits for `ops replay`, as after the last retry.
- HubSpot reads have no `delivery_attempt` row: their class is in the job's output, which the dead-letter copy
  keeps as `source_output`.
- The triage job doesn't use the classes: its retries are unchanged.

### Findings

| Case                                              | What the tests showed                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sweeper under load                                | 900 jobs on three queues, 9 of them left `active` by a dead process: one pass expired and completed all of them in about 29 s with HubSpot's client limit lifted                                                                                                                  |
| Throughput on the real limit                      | A conversion job made about 2.6 HubSpot requests. At the client's 50 per 10 s that is about 2 conversion jobs a second, so a 240 s sweep clears **roughly 470** (computed, not measured). More waits for the next pass                                                            |
| Worker SIGKILLed mid-send                         | The job expires, is retried and resends the same event ID. The platform can receive it twice (Meta keeps the first copy; Google reads the repeat as an adjustment). The ledger holds **no attempt** for the killed send                                                           |
| Killed send, then a policy forbids resending      | **A bug found and fixed:** the row could become `not_sent_policy` although the platform might have it. A claim left by a dead process, like an unanswered send, now keeps the row `unknown` until a platform answers                                                              |
| Retry refused after an unanswered send            | Stays `unknown` (`unknown; retry refused: auth: …`). Only a refusal of the data itself (`bad_data`) ends it as `rejected`                                                                                                                                                         |
| Claim lifetime (150 s) against the queue          | A retry while a dead process's claim is fresh is refused as busy and spends a retry. With the real 120 s limit and 30 to 60 s first backoff at most the first retry should meet it (reasoned, not measured)                                                                       |
| Google token refused or unreachable               | **A bug found and fixed:** the error left the row `pending: sending` with no reason. The claim is now released: `rejected` (`auth`) or retried (`transient`)                                                                                                                      |
| Timeout                                           | `unknown` on every attempt and after the dead letter; never `rejected`                                                                                                                                                                                                            |
| 500, then success                                 | Two attempts (`unknown`/`transient`, `accepted`), no dead letter                                                                                                                                                                                                                  |
| Dead letters replayed by two operators, and again | Each event accepted once; the second replay lists nothing. A row already accepted for processing is only polled                                                                                                                                                                   |
| Changes arriving out of order                     | Each action is recorded once with the time it happened, and a redelivered webhook adds nothing. **Limit:** if two changes to the _same_ once-per-lead action arrive reversed, the first processed wins, so the event can carry the later time. A recorded time is never rewritten |

### Replay, redeliver and backfill

| Command              | For                                                             | Twice is safe because                                                       |
| -------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `pnpm ops replay`    | a job in a dead-letter queue                                    | the copy is deleted in the replay's transaction; the ledger blocks resends  |
| `pnpm ops redeliver` | a `rejected` (or unwaited `unknown`) row whose job completed    | the row is reopened and its job sent in one transaction, under the row lock |
| `pnpm ops backfill`  | a stored change or recorded event with no job and no ledger row | job IDs are deterministic; the ledger blocks resends                        |

`redeliver` and `backfill` are dry runs unless `--apply`. The console's `/console/dlq` and
`/console/deliveries/<id>` are read only, behind `ADMIN_PASSCODE` (HTTP Basic).

## Consequences

- Every queue's `expireInSeconds` must be longer than its slowest handler: an expired job is retried while the
  first attempt may still run. It is also the recovery delay when a process is killed.
- pg-boss rate-limits each maintenance step per queue across all instances (`monitorIntervalSeconds`, 60 s).
- The sweeper, the worker and the web app may run different commits for a while. The last `ensureQueues` wins,
  so an old deployment can put an old option back until it is replaced.
- The spike route, `spike-echo` and `spike-kill` stay until `after()` has been checked on Vercel. Nothing else
  creates those queues.

## Not yet verified

- Which error codes the platforms actually return. The classifiers follow the documented shapes only.
- The local worker against the hosted database (the sweeper on Actions does run against the session pooler)
  ([Phase 4 evidence](../evidence/phase-4/README.md), "Blocked on Zain").
- `after()` and `attachDatabasePool` on real Vercel. Locally `attachDatabasePool` is a no-op
  ([Spike A evidence](../evidence/spike-a/README.md), "Blocked on Zain").

Supavisor was checked from the Mac on 2026-11-28 (Spike A evidence, "Live on Supabase").

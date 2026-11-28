# Phase 4: queue core (PLAN Phase 4)

- **Date:** 2026-11-29. **Branch:** `phase/4`. **Machine:** macOS, Node 26.5.0 locally (CI uses 24), pnpm 11.21.0,
  Postgres 17 in `llp-postgres-1`, database `phase4` on `localhost:5433`. pg-boss 12.40.0.
- **Nothing here ran against Supabase, GitHub Actions, Vercel or Sim.** The one live call is `hs:ping` (`02`).
  Everywhere else HubSpot is a local stand-in: `hs:replay` signing with a synthetic client secret, and in `04` a fake
  token endpoint and CRM API (`@repo/crm-hubspot/testing`), so nothing there is a HubSpot response.
- **Result:** queue core done locally. The first hosted sweeper run is **Blocked on Zain** (below).

## Files

| File                                             | What it is                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-upgrade-reset-local.txt`                     | A database with Phase 3's `triage`: `ops queues` shows the drift, a sweep fails loudly, `reset-local` (dry run, run, no-op), `ops queues` healthy                   |
| `02-hs-ping-live.txt`                            | **Live:** one read-only GET per developer test account, both `200`                                                                                                  |
| `03-webhook-routing.txt`, `.sh`                  | `hs:replay` into `next start --port 3100` (production build): retries give one triage job keyed per contact; stage changes enqueue nothing                          |
| `server-logs.txt`, `next-build.txt`              | That server's routing lines (IP redacted), and the build                                                                                                            |
| `04-worker-dlq-replay-stop.txt`, `queue-demo.ts` | The real worker and CLIs: `ops queues` before and after, dead-letters, release and hold, replay (dry run, run, second run), SIGTERM mid-job, SIGINT idle, one sweep |
| `05-tests-{queue,web,worker}.txt`                | Verbose Vitest output on real Postgres: queue (all), web (intake and routing), worker (all)                                                                         |

## How it was produced

```sh
pnpm install && pnpm db:generate && pnpm --filter @repo/queue migrate
# 01: on the database as Phase 3 left it
pnpm ops queues; pnpm ops sweep --once --budget 30
pnpm --filter @repo/queue reset-local --dry-run
pnpm --filter @repo/queue reset-local      # twice
pnpm ops queues
pnpm hs:ping --account demo,eval           # 02
(cd apps/web && pnpm exec next build)
(cd apps/web && HUBSPOT_CLIENT_SECRET=synthetic-offline-secret-phase4 \
  PUBLIC_WEBHOOK_URL=http://localhost:3100/api/webhooks/hubspot pnpm exec next start --port 3100) &
docs/evidence/phase-4/03-webhook-routing.sh > docs/evidence/phase-4/03-webhook-routing.txt
pnpm --filter @repo/worker exec tsx ../../docs/evidence/phase-4/queue-demo.ts \
  > docs/evidence/phase-4/04-worker-dlq-replay-stop.txt
```

`01` and `02` were made before the later commits of the branch. `03` and `04` print the commit they ran at
(`1ab81a0`); after it only comments, docs and one backoff test changed. Local paths are shortened to `<repo>`.

## Verified (locally)

1. **A duplicate webhook gives one triage job** (`03`: attempts 0, 1, 2 answer `enqueued 1`, then `duplicates 1`),
   with `singletonKey` `portal:contact`, `key_strict_fifo`, 8 retries, heartbeat 90 s, expiry 600 s.
2. **Routing** (`server-logs.txt`): contact creation → `triage`; `lifecyclestage`, `hs_lead_status` and `dealstage`
   changes → `log_only` with `wouldEnqueue`; nothing on `conversion-*`.
3. **No loop** (`test/hubspot-routing.test.ts`): after one creation and its run, the approval's write-back
   (`triage_disposition`, `hs_lead_status`, `lifecyclestage` with `changeSource INTEGRATION`, delivered twice) adds
   no job and no second run. "Run" here is one invocation of a stand-in `triage` handler; Sim comes in Phase 5.
4. **Poison → dead-letter** after 8 retries (9 attempts) on every app queue, with the real options except that the
   delay is zero. With the real options the first retry waits 30 to 60 s (test). The full 2 to 3 hours was not run.
5. **Hold and release** (test, and `04` steps 1–4): the next triage job of the contact runs after the release;
   the next `conversion-meta` job waits and `getBlockedKeys()` shows the contact.
6. **The sweeper never works `triage`** (test, `04` step 9): it refuses a triage handler, leaves a waiting triage
   job `created`, releases held triage keys and reports the keys still held.
7. **Replay** (`04` step 5, tests): a held job is retried in place (same id and creation time, ahead of the waiting
   one); a released one is sent again under its id; a second replay finds nothing.
8. **Graceful stop** (`04` steps 7–8): SIGTERM to the `pnpm` process during an 8 s job: the worker waited, the job
   completed, exit 0 after 6.8 s. SIGINT idle: exit 0 in 26 ms. No process left.
9. **`ensureQueues`** creates, updates and refuses a policy change (tests, `01`).
10. **Connect retry:** `boss.start()` through a proxy that resets connections: a second instance starts; a missing
    schema is not retried (test). **LISTEN restart:** tested by emitting pg-boss's warning during `start()`.

## Assumed or not tested

- **Everything hosted:** the sweeper on Actions, the worker against Supabase, the timing table in ADR 0002 (chosen
  from the 0.4 s round trip measured on 2026-11-28, not re-measured with these settings), `sweeper.yml` itself (only
  parsed as YAML), the Better Stack ping.
- That one daily `GET` keeps a developer test account from expiring (the PLAN's premise).
- `changeSource` on writes by the OAuth app or Sim's HubSpot block, and their `sourceId` (**UNVERIFIED**; only the
  service key's `INTEGRATION` was seen live). Sending to `triage` doesn't depend on it.
- A real LISTEN failure. Ctrl-C from a terminal (which signals the whole process group).
- A handler longer than the 30 s stop timeout during shutdown.
- `after()` draining anything: no queue qualifies yet.

## Blocked on Zain

The first hosted sweeper run.

1. **Before the web app first receives a webhook with this code**, check Supabase:
   `select name, policy from pgboss.queue`. On 2026-11-28 it held only `__pgboss__send-it`. If an app queue with
   another policy exists by now, `ensureQueues` refuses it (webhooks answer 500) until a migration step deletes it.
2. Merge, so that `migrate.yml` and `sweeper.yml` are on `main`.
3. GitHub → the `production` environment: secrets `DATABASE_URL` (transaction pooler `:6543`) and `DIRECT_URL`
   (session pooler `:5432`), both ending in `?sslmode=verify-full`; `HUBSPOT_SERVICE_KEY_DEMO` and `_EVAL`;
   optionally `BETTERSTACK_HEARTBEAT_URL`.
4. Repository variable `DEPLOY_ENABLED=true`.
5. Actions → `sweeper` → _Run workflow_ with `daily` ticked. Expect `"sweep":{"ok":true,…}`, two `"outcome":"ok"`
   ping lines, and the heartbeat step (or "skipped"). A first run creates the eight queues.
6. Save the log here as `hosted/`, then check that scheduled runs appear (GitHub may delay them).

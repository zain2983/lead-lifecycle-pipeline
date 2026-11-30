# Threat model

Scope: the web app (Vercel), the local worker and operator CLIs, the GitHub workflows and the Postgres they
share. Synthetic data only (CLAUDE.md rule 1), but the controls are written as if the data were real. Written in
Phase 14 (2026-12-01) from the code; nothing here was probed against a live system.

## Entry points

The inventory as found at the start of the pass (commit `96cc803`). **Gap** marks what this pass changes.

### HTTP (apps/web)

| Entry point                                                        | Who may call it                       | How that's checked                                                                                                           | What it can write                                                                                                                        |
| ------------------------------------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/collect`                                                | any browser                           | none; zod, 32 kB cap, JSON content type. **Gap: no rate limit**                                                              | `attribution_session`, `consent_record`, `site` (the fixed demo sites)                                                                   |
| `POST /api/lead`                                                   | any browser                           | Turnstile, reserved-domain guard, daily cap. **Gap: no rate limit** (the guards run after parsing and an outside call)       | `lead`, `consent_record`, `identifier`, `conversion_event`, `delivery_status`, queue jobs; one HubSpot contact upsert in the form portal |
| `POST /api/webhooks/hubspot`                                       | HubSpot                               | signature v3 with a 5-minute window, before parsing                                                                          | `crm_event`, queue jobs, a PII purge                                                                                                     |
| `POST /api/sim/approvals`                                          | the Sim workflow                      | shared secret header, before the body is read. **Gap: 500, not 503, when unset**                                             | `approval` (pending only)                                                                                                                |
| `POST /api/console/approvals/{id}`                                 | admin                                 | passcode in the body. **Gap: no limit on guesses; 500 when unset**                                                           | the decision on one `approval` row                                                                                                       |
| `POST /api/console/corrections/{id}`                               | admin                                 | passcode in the body. **Gap: as above**                                                                                      | the decision on one `correction_batch`                                                                                                   |
| `GET /api/hubspot/oauth/start`                                     | **Gap: anyone**                       | none                                                                                                                         | a state cookie                                                                                                                           |
| `GET /api/hubspot/oauth/callback`                                  | HubSpot's redirect                    | `state` equals the cookie. **Gap: the caller can choose both, so any portal can store a token** (needs a valid HubSpot code) | `oauth_token`                                                                                                                            |
| `POST`, `GET /api/spikes/queue`                                    | **Gap: anyone when `SPIKE_ROUTES=1`** | env flag only                                                                                                                | `heartbeat`, a queue job; reads a job's output                                                                                           |
| `GET /api/health`                                                  | anyone                                | none                                                                                                                         | nothing                                                                                                                                  |
| `GET /go/{mode}`                                                   | anyone                                | fixed relative redirect                                                                                                      | nothing                                                                                                                                  |
| `GET /scenarios/pixel-stub`                                        | anyone                                | none                                                                                                                         | nothing                                                                                                                                  |
| `/`, `/sites/**`, `/scenarios/**`, `/case-studies/agent`           | anyone                                | public pages, no database reads                                                                                              | nothing (their scripts call `/api/collect` and `/api/lead`)                                                                              |
| `/console/approvals`                                               | **Gap: anyone**                       | none, though it shows proposals quoting a lead's words and approvers' names                                                  | nothing (its form posts to the API above)                                                                                                |
| `/console/dlq`, `/console/deliveries/{id}`, `/console/corrections` | admin                                 | `proxy.ts` Basic auth and `requireAdmin()` on the page; 503 when unset                                                       | nothing                                                                                                                                  |

There are no server actions (`"use server"` appears nowhere). `apps/web/proxy.ts` only guards console pages.

### Command line (an operator's machine, holding `.env`)

Whoever can run these already holds the database URL, so the operating-system account is the control.

| Entry point                                                                  | What it can write                                                          |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm --filter @repo/worker start`, `start:conversions`                      | queue jobs, ledger, agent runs; HubSpot, Sim, ad platforms when configured |
| `pnpm ops sweep \| queues \| replay \| redeliver \| backfill \| corrections` | queues, ledger, correction batches                                         |
| `pnpm scenario sales`                                                        | HubSpot deals in the demo account                                          |
| `pnpm hs:setup \| hs:seed \| hs:ping \| hs:replay`                           | HubSpot test accounts; `hs:replay` posts a signed fixture to the webhook   |
| `pnpm eval …`                                                                | eval tables, recordings                                                    |
| `pnpm db:deploy`, `db:migrate`, `@repo/queue migrate` and `reset-local`      | schema; `reset-local` empties local queues                                 |

### GitHub Actions

| Workflow           | Trigger                        | Secrets                                                 | What it can write                                                       |
| ------------------ | ------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ci.yml`           | pull request, push to `main`   | the default token, read only                            | nothing outside its own job                                             |
| `evals-replay.yml` | pull request, push to `main`   | none                                                    | nothing                                                                 |
| `migrate.yml`      | push to `main` (paths), manual | `production`: `DIRECT_URL`                              | production schema                                                       |
| `sweeper.yml`      | schedule, manual               | `production`: database, HubSpot, ad platform, heartbeat | production queues and ledger. Its logs are as visible as the repository |

## Signatures

Two callers sign what they send. Both are checked before the body is parsed, and both routes answer 503 when
their secret is unset. `apps/web/test/signatures.test.ts` calls the route handlers against a real Postgres and
counts the rows afterwards.

| Caller                    | Check                                                                                                   | Refused in the tests, with nothing written                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| HubSpot                   | signature v3 (HMAC-SHA256 over method, `PUBLIC_WEBHOOK_URL`, raw body, timestamp), 5 minutes either way | none, another secret, a changed body, non-JSON, stale, future; unset secret or URL (503) |
| Sim approval notification | shared secret header, compared in constant time                                                         | none, wrong, rotated out; unset or short secret (503)                                    |

The Sim secret carries no timestamp, so a captured request can be sent again. It can only record the same pending
proposal for a run that exists (one per run), and can't approve it.

## Writes

Every route that writes takes the admin passcode or a signature, and answers 503 when that secret is unset.
`/api/collect` and `/api/lead` are the two public writes, by design (see Rate limits).

| Route                                                  | Requires                                                                                                    | Test                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `POST /api/console/approvals/{id}`, `corrections/{id}` | the passcode in the form body, so remembered Basic auth can't be used from another site                     | `test/admin-writes.test.ts`  |
| `GET /api/hubspot/oauth/start`                         | the passcode (Basic)                                                                                        | `test/hubspot-oauth.test.ts` |
| `GET /api/hubspot/oauth/callback`                      | a `state` signed under the passcode and equal to the cookie, or, with no `state`, a known portal (ADR 0006) | `test/hubspot-oauth.test.ts` |
| `POST /api/webhooks/hubspot`, `/api/sim/approvals`     | see Signatures                                                                                              | `test/signatures.test.ts`    |

Replay, redeliver, backfill and correction submission have no route: they are `pnpm ops` commands.

**Spike routes: removed.** `/api/spikes/queue` (POST wrote a heartbeat and a job, GET returned a job's output,
both unauthenticated when `SPIKE_ROUTES=1`) is deleted with its flag and proof script. Its evidence stays in
`docs/evidence/spike-a/`. The `spike-echo` queue and handler stay: tests and the kill spike use them. Whether
`SPIKE_ROUTES` is still set on Vercel wasn't checked (no live calls); nothing reads it now.

## Rate limits

`/api/collect`, `/api/lead`, the two console decision routes and the two OAuth routes are limited per client
address, with the choice, the numbers and what they don't cover in
[ADR 0012](../adr/0012-rate-limits.md). Tests: `apps/web/test/rate-limit.test.ts`.

## Logs and public pages

`redact`, `redactText`, `logLine` and `errorText` (`packages/core/src/redact.ts`) are the one helper. The web
app, the worker, the ops and HubSpot CLIs, the delivery handlers, pg-boss errors and a failed job's stored output
go through it. Every API route runs inside `guarded`, so an error that escapes is logged redacted, not by Next.

| What                                                                              | How it is found                                            |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| emails (also `%40`), phones, IPv4 and IPv6, click IDs, `_fbc`/`_fbp`, OAuth codes | shape                                                      |
| HubSpot, Google, Meta, bearer and JWT tokens, database passwords                  | shape                                                      |
| names, company, approver, comment, passcode, user agent                           | the key they sit under, in an object or a quoted body      |
| a Prisma error                                                                    | only its last line (the reason); the rest quotes the query |

Not found: a name or a bare digit-string phone in free text with no key. A platform's error body is otherwise kept
as it came back (CLAUDE.md rule 3).

Kept on purpose, and not logs: the database rows themselves, the delivery ledger (redacted per destination), and
`HUBSPOT_WEBHOOK_CAPTURE_DIR`, which writes raw deliveries to a local directory and is ignored on Vercel.
`pnpm eval` prints synthetic eval cases. The dev-only spike scripts are not covered.

**Public pages show no database row.** `/console/approvals` quoted a lead's message and showed approvers' names to
anyone; it now needs the passcode like the other console pages.

Tests: `packages/core/test/redact.test.ts`, `log-helper.test.ts`; `apps/web/test/pii-logs.test.ts` (runs the main
paths with synthetic personal data and reads everything written to the console), `public-pages.test.ts`.

## Secrets

Secrets come from the environment only. `pnpm secrets:check` runs in CI and fails when a tracked file holds a
HubSpot key, a Google API key or OAuth secret, a Meta or Sim token, a private key, or a Postgres URL with a
password for a host that isn't local or reserved; or when an `.env*` file (other than `.env.example`), `*.pem` or
`*.key` file is tracked. A line marked `secrets-check: fake` is skipped: five such lines in the TLS tests. It
reads the current files, not git history, and knows only these shapes. Tests: `packages/core/test/secret-scan.test.ts`.

## Dependencies

`pnpm audit`, 2026-12-01.

| Advisory                          | Package and path                                              | Ships to production                                           | Action                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| GHSA-7589-6fvf-x4pw (high, ReDoS) | `effect` 3.20.0, pinned by `prisma` > `@prisma/config` 7.10.1 | listed by `--prod`; used by the Prisma CLI to read its config | **fixed**: override to `^3.22.1` (3.22.5 resolved) in `pnpm-workspace.yaml`; generate, validate, deploy and tests pass |
| GHSA-g3hv-75wg-m249 (moderate)    | `minimatch` under `@hubspot/cli` (root dev dependency)        | no                                                            | open: the fix is a new major under a third party's tree. It runs only on an operator's machine, on this repo's files   |
| GHSA-3g3m-2fjr-6pw4 (moderate)    | `glob`, same path                                             | no                                                            | open, same reason                                                                                                      |

After the fix, `pnpm audit --prod` reports no known vulnerabilities. CI doesn't run the audit.

# Threat model

Scope: the web app (Vercel), the local worker and operator CLIs, the GitHub workflows and the Postgres they
share. Synthetic data only (CLAUDE.md rule 1), but the controls are written as if the data were real. Written in
Phase 14 (2026-12-01) from the code; nothing here was probed against a live system.

## Entry points

As they are after the pass. "Was" says what changed from commit `96cc803`.

### HTTP (apps/web)

| Entry point                                                   | Who may call it    | How that's checked                                                                                                          | What it can write                                                                                                              | Was                                                 |
| ------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `POST /api/collect`                                           | any browser        | zod, 32 kB, JSON content type, rate limit                                                                                   | `attribution_session`, `consent_record`, the fixed demo `site` rows, `rate_limit_window`                                       | no limit                                            |
| `POST /api/lead`                                              | any browser        | rate limit, Turnstile, reserved-domain guard, daily cap                                                                     | `lead`, `consent_record`, `identifier`, `conversion_event`, `delivery_status`, queue jobs; one HubSpot contact upsert          | no limit                                            |
| `POST /api/webhooks/hubspot`                                  | HubSpot            | signature v3, 5-minute window, before parsing; 503 unconfigured                                                             | `crm_event`, queue jobs, a PII purge                                                                                           | 500 unconfigured                                    |
| `POST /api/webhooks/gohighlevel`                              | HighLevel          | Ed25519 signature before parsing, signed time, location list; limit on refused; 256 kB; 503 unconfigured                    | `gohighlevel_event`, `gohighlevel_contact_link`, queue jobs, `rate_limit_window`                                               |
| `POST /api/webhooks/typeform`                                 | Typeform           | HMAC-SHA256 signature before parsing, form list; limit on refused; 256 kB; reserved-data guard; daily cap; 503 unconfigured | `lead`, `consent_record`, `identifier`, `conversion_event`, `typeform_response`, session gaps, queue jobs, `rate_limit_window` | new                                                 |
| `POST /api/sim/approvals`                                     | the Sim workflow   | shared secret and Sim's timestamp, before the body is read                                                                  | `approval` (pending only)                                                                                                      | 500 unconfigured                                    |
| `POST /api/console/approvals/{id}`, `corrections/{id}`        | admin              | passcode in the body; rate limit; 503 unconfigured                                                                          | the decision on one row                                                                                                        | no limit; 500 unconfigured                          |
| `GET /api/hubspot/oauth/start`                                | admin              | passcode (Basic); rate limit; 503 unconfigured                                                                              | a state cookie                                                                                                                 | open to anyone                                      |
| `GET /api/hubspot/oauth/callback`                             | HubSpot's redirect | signed `state` and its cookie, or a known portal; rate limit                                                                | `oauth_token`                                                                                                                  | any caller could store a token for their own portal |
| `GET /api/health`                                             | anyone             | none                                                                                                                        | nothing (answers the commit and time)                                                                                          |                                                     |
| `GET /go/{mode}`, `/scenarios/pixel-stub`                     | anyone             | fixed relative redirect; none                                                                                               | nothing                                                                                                                        |                                                     |
| `/`, `/sites/**`, `/scenarios/**`, `/case-studies/**`         | anyone             | public pages, no database reads                                                                                             | nothing (their scripts call the two public APIs)                                                                               |                                                     |
| `/status`                                                     | anyone             | counts only; one read per 30 seconds per instance                                                                           | nothing                                                                                                                        |                                                     |
| `/console/approvals`, `dlq`, `deliveries/{id}`, `corrections` | admin              | `proxy.ts` Basic auth (failures limited) and `requireAdmin()`                                                               | nothing                                                                                                                        | `approvals` was public                              |
| `/api/spikes/queue`                                           | removed            |                                                                                                                             |                                                                                                                                | open when `SPIKE_ROUTES=1`                          |

There are no server actions (`"use server"` appears nowhere). `apps/web/proxy.ts` only guards console pages (`/console/*`).

### Command line (an operator's machine, holding `.env`)

Whoever can run these already holds the database URL, so the operating-system account is the control.

| Entry point                                                                  | What it can write                                                          |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm --filter @repo/worker start`, `start:conversions`                      | queue jobs, ledger, agent runs; HubSpot, Sim, ad platforms when configured |
| `pnpm ops sweep \| queues \| replay \| redeliver \| backfill \| corrections` | queues, ledger, correction batches                                         |
| `pnpm scenario sales`                                                        | HubSpot deals in the demo account                                          |
| `pnpm hs:setup \| hs:seed \| hs:ping \| hs:replay`                           | HubSpot test accounts; `hs:replay` posts a signed fixture to the webhook   |
| `pnpm eval …`                                                                | eval tables, recordings                                                    |
| `pnpm --filter @repo/worker helpdesk` (listens on `127.0.0.1`)               | `ticket_subject`, ticket agent runs and approvals; Sim                     |
| `pnpm --filter @repo/crm-gohighlevel run install-app`                        | `gohighlevel_oauth_token`                                                  |
| `pnpm db:deploy`, `db:migrate`, `@repo/queue migrate` and `reset-local`      | schema; `reset-local` empties local queues                                 |

### GitHub Actions

| Workflow           | Trigger                        | Secrets                                                                | What it can write                                                       |
| ------------------ | ------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ci.yml`           | pull request, push to `main`   | the default token, read only                                           | nothing outside its own job                                             |
| `evals-replay.yml` | pull request, push to `main`   | none                                                                   | nothing                                                                 |
| `migrate.yml`      | push to `main` (paths), manual | `production`: `DIRECT_URL`                                             | production schema                                                       |
| `sweeper.yml`      | schedule, manual               | `production`: database, HubSpot, HighLevel app, ad platform, heartbeat | production queues and ledger. Its logs are as visible as the repository |

The local fake helpdesk (`127.0.0.1` only; Sim reaches it from Docker) takes the Human block's notification
with the shared approval secret, decisions with the admin passcode, and intake, reads and the one conditional
write with its bearer token. Its approvals are `approval` rows, which the console above also lists and decides;
for a ticket the console shows no free text (ADR 0019).

## Signatures

Four callers sign what they send, or share a secret. All are checked before the body is parsed, and their routes answer 503 when
their secret or key is unset. `apps/web/test/signatures.test.ts` calls the route handlers against a real Postgres and
counts the rows afterwards.

| Caller                    | Check                                                                                                                                                                                                                                                                   | Refused in the tests, with nothing written                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HubSpot                   | signature v3 (HMAC-SHA256 over method, `PUBLIC_WEBHOOK_URL`, raw body, timestamp), 5 minutes either way                                                                                                                                                                 | none, another secret, a changed body, non-JSON, stale, future; unset secret or URL (503)                                                                       |
| HighLevel                 | `X-GHL-Signature` (Ed25519 over the raw body, HighLevel's published key); the body's `timestamp` at most 24 hours old, 5 minutes ahead; `locationId` listed ([ADR 0018](../adr/0018-gohighlevel.md)). Tests use their own key pair (`test/gohighlevel-webhook.test.ts`) | none, another key, a changed body, legacy header only, stale, future: refused. Another location or app: acknowledged, not stored. Unset key or locations (503) |
| Typeform                  | `Typeform-Signature` (`sha256=` + base64 HMAC-SHA256 of the raw body, our secret); **no timestamp**, so the response token makes a replay a no-op ([ADR 0020](../adr/0020-typeform.md))                                                                                 | none, another secret, a changed body, no prefix: refused. Another form, off-list data: acknowledged, not stored. Unset or short secret, bad form map (503)     |
| Sim approval notification | shared secret header, compared in constant time; `x-webhook-timestamp` within 5 minutes either way                                                                                                                                                                      | none, wrong, rotated out, no or stale timestamp; unset or short secret (503)                                                                                   |

Sim sends `x-webhook-timestamp` (milliseconds; seen on the captured notification in `docs/evidence/phase-5/`)
but **signs nothing**. The window refuses a captured request sent again as it was after 5 minutes. Whoever holds
the secret can write a new timestamp, so it isn't proof of origin. Even then the request can only record a pending
proposal for a run that exists (one per run), and can't approve it. A refused notification doesn't lose the
proposal: the worker reads the paused run and records it. The Docker VM's clock must be within 5 minutes of the
web app's. Not tried against a running Sim since the check was added.

## Writes

Every route that writes takes the admin passcode or a signature, and answers 503 when that secret is unset.
`/api/collect` and `/api/lead` are the two public writes, by design (see Rate limits).

| Route                                                  | Requires                                                                                                    | Test                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `POST /api/console/approvals/{id}`, `corrections/{id}` | the passcode in the form body, so remembered Basic auth can't be used from another site                     | `test/admin-writes.test.ts`        |
| `GET /api/hubspot/oauth/start`                         | the passcode (Basic)                                                                                        | `test/hubspot-oauth.test.ts`       |
| `GET /api/hubspot/oauth/callback`                      | a `state` signed under the passcode and equal to the cookie, or, with no `state`, a known portal (ADR 0006) | `test/hubspot-oauth.test.ts`       |
| `POST /api/webhooks/hubspot`, `/api/sim/approvals`     | see Signatures                                                                                              | `test/signatures.test.ts`          |
| `POST /api/webhooks/gohighlevel`                       | see Signatures                                                                                              | `test/gohighlevel-webhook.test.ts` |
| `POST /api/webhooks/typeform`                          | see Signatures                                                                                              | `test/typeform-webhook.test.ts`    |

Replay, redeliver, backfill and correction submission have no route: they are `pnpm ops` commands.

**Spike routes: removed.** `/api/spikes/queue` (POST wrote a heartbeat and a job, GET returned a job's output,
both unauthenticated when `SPIKE_ROUTES=1`) is deleted with its flag and proof script. Its evidence stays in
`docs/evidence/spike-a/`. The `spike-echo` queue and handler stay: tests and the kill spike use them. Whether
`SPIKE_ROUTES` is still set on Vercel wasn't checked (no live calls); nothing reads it now.

## Rate limits

`/api/collect`, `/api/lead`, the two console decision routes and the two OAuth routes are limited per client
address, and so are refused HighLevel and Typeform deliveries (300 a minute each) and failed Basic-auth attempts on the console pages (20 per 5 minutes; after that even the right
passcode waits). The choice, the numbers and what they don't cover are in
[ADR 0012](../adr/0012-rate-limits.md). Tests: `apps/web/test/rate-limit.test.ts`, `console.test.ts`.

## Response headers

`apps/web/lib/security-headers.ts`, set by `next.config.ts` on every response. Tests:
`apps/web/test/security-headers.test.ts`; `apps/web/e2e/security.spec.ts`, and every browser test fails on a
Content-Security-Policy violation on this app's pages.

| Header                      | Value                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy`   | `default-src 'self'`; Turnstile the only outside origin; `object-src 'none'`; `base-uri` and `form-action` `'self'`; `frame-ancestors 'none'` |
| `X-Content-Type-Options`    | `nosniff`                                                                                                                                     |
| `Referrer-Policy`           | `strict-origin-when-cross-origin`                                                                                                             |
| `Strict-Transport-Security` | one year, on the Vercel production deployment only; no subdomains, no preload                                                                 |

Residual: `script-src` and `style-src` allow `'unsafe-inline'`, because Next.js writes inline scripts and nonces
would force every page to be rendered per request through the proxy. So the policy limits where scripts, frames
and requests may go, and doesn't stop an injected inline script. Adding a tag manager or an ad pixel needs its
origins added. The deployed headers haven't been checked on Vercel.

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
anyone; it now needs the passcode like the other console pages. The one public page that reads the database, `/status`,
shows counts, dates and values from the project's own fixed lists: no lead text, name, contact detail or record ID
(`apps/web/test/status.test.ts` seeds all of them and looks for each on the page).

Tests: `packages/core/test/redact.test.ts`, `log-helper.test.ts`; `apps/web/test/pii-logs.test.ts` (runs the main
paths with synthetic personal data and reads everything written to the console), `public-pages.test.ts`, `status.test.ts`.

## Traces

With `OTEL_EXPORTER_OTLP_ENDPOINT` set, the web app and the workers send spans to that endpoint over OTLP/HTTP
([ADR 0022](../adr/0022-opentelemetry-traces.md)): the exporter is a new place data leaves. Unset, nothing is
registered and nothing is sent. Spans hold IDs, counts, states, reason codes, queue and destination names and a path
template: attributes go through `redact()`, error text through `errorText()`, and a test over every exported span of a
sale checks them against the lead's email, phone and click IDs. Trace and span IDs also go into log lines and into
the pg-boss job row (W3C trace ID and span ID only). The exporter's headers (`OTEL_EXPORTER_OTLP_HEADERS`) are
secrets, environment only. The local Collector and Jaeger bind to 127.0.0.1 and keep traces in memory.
Tests: `packages/destinations/delivery/test/trace.test.ts`, `packages/telemetry/test/telemetry.test.ts`.

**Sentry** ([ADR 0023](../adr/0023-sentry.md)) is a second place data leaves, per app, only while its DSN is set: the
same spans over OTLP, plus error events and logs. Every `dataCollection` category is off (no user fields, cookies,
headers, bodies, query strings, database query data, queue arguments or local variables), and on the server and the
worker events and logs also pass through `redactText`. The browser sends events directly to the ingest origin, which the
CSP's `connect-src` allows only when a DSN is set; a browser error message is not scrubbed. A DSN lets a client send
events but not read them; the auth token (`SENTRY_AUTH_TOKEN`) is a build-time secret. Tests:
`packages/telemetry/test/sentry.test.ts`, `apps/web/test/security-headers.test.ts`.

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

## Threats

STRIDE, one row per threat that matters here. Test paths are under `apps/web/test/` unless they say otherwise.

| STRIDE                 | Threat                                                                         | Where                          | Control                                                                                                                     | Test                                                                                             | Residual                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Spoofing               | Forged or replayed HubSpot events (including a privacy deletion)               | webhook                        | signature v3, 5-minute window                                                                                               | `signatures.test.ts`                                                                             | a captured request replays inside 5 minutes; the dedupe key makes it a no-op                                                                    |
| Spoofing               | Forged or replayed HighLevel events                                            | webhook                        | Ed25519 signature, 24-hour window, one row per webhook ID                                                                   |
| Spoofing               | A body HighLevel signed for another app or account (one key signs all)         | webhook                        | location list, strict event types, `GHL_APP_ID` where set. **Residual:** the signature never says the body was meant for us |
| Spoofing               | Forged or replayed Typeform responses                                          | webhook                        | HMAC signature; unique response token                                                                                       | `typeform-webhook.test.ts`                                                                       | whoever holds the secret can create leads, within the daily cap                                                                                 |
| Spoofing               | Anyone submitting the public Typeform, with edited hidden fields               | Typeform                       | the site comes from settings; hidden fields are validated like `/api/lead`'s; reserved-data guard; daily cap                | `typeform-webhook.test.ts`                                                                       | no Turnstile on our side: Typeform's spam controls are all there is. Edited consent or click values are believed, as on our own form            |
| Information disclosure | Click IDs sent to Typeform in the frame address before any consent             | capture                        | ad identifiers only with `ad_storage`; page addresses lose their query without it                                           | `packages/capture/test/embed.test.ts`, `e2e/typeform.spec.ts`                                    | a frame the visitor has started keeps the values it was built with after a withdrawal                                                           |
| Denial of service      | Forged deliveries flooding the Typeform route                                  | webhook                        | per-address limit on refused requests, 256 kB cap read as it arrives                                                        | `typeform-webhook.test.ts`                                                                       | signed deliveries aren't limited; over the daily cap they are retried, and a webhook that only fails can be disabled by Typeform                |
| Tampering              | A workflow or integration moving an opportunity, counted as a person's outcome | worker                         | only declared pipelines convert; registered own writes are dropped. **Residual:** HighLevel names no author                 |
| Spoofing               | A forged approval proposal                                                     | Sim notification               | shared secret, 5-minute timestamp window                                                                                    | `signatures.test.ts`, `sim-approvals.test.ts`                                                    | no body signature: whoever holds the secret can record a proposal for an existing run                                                           |
| Spoofing               | Someone else's HubSpot portal installed                                        | OAuth                          | signed `state` behind the passcode; known-portal rule                                                                       | `hubspot-oauth.test.ts`                                                                          | the `state` is an HMAC under the passcode, so a weak passcode could be guessed offline from a captured one: generate it (`openssl rand`)        |
| Spoofing               | Passcode guessing                                                              | console, OAuth start           | 16 characters minimum; limits on the API routes and on failed console Basic auth                                            | `rate-limit.test.ts`, `console.test.ts`                                                          | many addresses get many budgets; someone sharing an admin's address can lock them out for 5 minutes; one shared passcode, no user accounts      |
| Tampering              | An unapproved CRM write                                                        | approvals                      | passcode in the body, first decision wins, re-read before write (ADR 0008)                                                  | `admin-writes.test.ts`, `sim-approvals.test.ts`                                                  | the approver's name is typed, not authenticated                                                                                                 |
| Tampering              | A cross-site form using remembered Basic auth                                  | console posts                  | the passcode must be in the body                                                                                            | `corrections-console.test.ts`                                                                    | none known                                                                                                                                      |
| Tampering              | Junk attribution and consent rows, or consent changed on a guessed session     | collect                        | rate limit; session IDs are random UUIDs the server makes                                                                   | `rate-limit.test.ts`, `collect.test.ts`                                                          | anyone can create sessions within the limit, or from many addresses                                                                             |
| Repudiation            | Who approved what                                                              | `approval`, `correction_batch` | decision, time and typed name stored; the ledger is append-only                                                             | `sim-approvals.test.ts`                                                                          | a shared passcode can't tell two admins apart                                                                                                   |
| Information disclosure | Personal data or a token in a span attribute, or sent to a trace backend       | web, workers                   | IDs only; `redact()` on attributes, `errorText()` on failures; off unless an endpoint is set                                | `packages/destinations/delivery/test/trace.test.ts`, `packages/telemetry/test/telemetry.test.ts` | a name in free text; a backend we don't control keeps what it is sent; hosted backends untested                                                 |
| Information disclosure | Personal data in logs                                                          | all processes                  | one redaction helper; `guarded` routes                                                                                      | `pii-logs.test.ts`, `packages/core/test/redact.test.ts`                                          | names or bare-digit phones in unkeyed free text                                                                                                 |
| Information disclosure | Personal data on a public page                                                 | console                        | passcode on every page that reads a row; `/status` reads counts only                                                        | `public-pages.test.ts`, `console.test.ts`                                                        | an admin sees lead text and CRM IDs, by design                                                                                                  |
| Information disclosure | A credential committed                                                         | repository                     | `.gitignore`, `pnpm secrets:check` in CI                                                                                    | `packages/core/test/secret-scan.test.ts`                                                         | known shapes only; history isn't scanned by CI                                                                                                  |
| Information disclosure | The database read through Supabase's Data API                                  | Postgres                       | row-level security on every table in `public`                                                                               | `packages/db/test/rls.test.ts`                                                                   | the `pgboss` schema relies on not being exposed by the API                                                                                      |
| Information disclosure | A refresh token read from the database                                         | `oauth_token`                  | AES-256-GCM, bound to the portal ID                                                                                         | `packages/crm-hubspot/test/token-crypto.test.ts`                                                 | the key and the database URL sit in the same environment                                                                                        |
| Information disclosure | The HighLevel refresh token read from the database                             | `gohighlevel_oauth_token`      | AES-256-GCM, bound to the location ID; never logged                                                                         |
| Denial of service      | Flooding the public routes                                                     | collect, lead                  | rate limit, body caps on these two, daily cap                                                                               | `rate-limit.test.ts`                                                                             | each refused request still costs a database write; no global ceiling; signed routes read the body up to the platform's limit before checking it |
| Denial of service      | Forged deliveries flooding the HighLevel route                                 | webhook                        | per-address limit on refused requests, 256 kB cap read as it arrives                                                        |
| Denial of service      | Many addresses filling the free database with sessions                         | collect                        | per-address limit; daily retention keeps at most 50,000 visits without a lead (ADR 0015)                                    | `retention.test.ts`                                                                              | visits of the last day aren't capped; the job runs daily and deletes only once `RETENTION_APPLY` is on                                          |
| Elevation of privilege | A workflow or pull request reaching production secrets                         | GitHub                         | `contents: read`; production secrets only in the `production` environment, used on `main` pushes and schedules              |                                                                                                  | actions are pinned to major tags, not commit SHAs; whether the environment restricts branches is a GitHub setting, not checked here             |
| Elevation of privilege | A spike route left on                                                          | web                            | removed                                                                                                                     |                                                                                                  | none                                                                                                                                            |

Not covered: nonce-based script policy, alerting on repeated refusals, rotation
procedures for the secrets, and any live probe of the deployed site.

## QA pass 2 (2026-12-01)

A second review of the whole public repository after PRs #30–#44, from the code, plus read-only `GET`/`HEAD`
requests to the production site (no `POST`, no probing, no load). Out of scope: the ticket-triage evals and
`packages/crm-hubspot/fixtures/`.

**Fixed** (each with a test that failed before the change):

| Finding                                                                                                                                                                                                       | Fix                                                                                                                                                                                                              | Test                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `pnpm audit --prod` showed a critical (`cross-spawn` 7.0.6, GHSA-ghv9-86vm-4v8m, under `@vercel/functions` and Prisma's dev tooling) and a high (`ws` 8.22.2, GHSA-37g9-w4hg-h9qr, under `@vercel/functions`) | overrides to `cross-spawn ^7.1.2` and `ws ^8.23.1` in `pnpm-workspace.yaml`; the audit is clean                                                                                                                  | `pnpm audit --prod`                  |
| `finishAgentRun` set a lead's `triage_disposition` from Sim's `written` output alone. A run that finished without an approval, or one whose output named another value than the person saw, changed the lead  | the disposition is set only when this run's `approval` row is `approved` and its stored proposal has that same disposition; otherwise it is left alone and the worker logs `disposition not set` with the reason | `apps/worker/test/approvals.test.ts` |
| `POST /api/webhooks/hubspot` read the whole body (`request.text()`) before checking the signature                                                                                                             | the body is read through the 256 kB bounded reader and a longer one is refused with 413, as the HighLevel and Typeform routes do                                                                                 | `apps/web/test/signatures.test.ts`   |
| `/api/collect` and `/api/lead` checked their 32 kB cap after reading the whole body, not as it arrived, which the table above claims                                                                          | `readJson` uses the bounded reader                                                                                                                                                                               | `apps/web/test/body-cap.test.ts`     |

**Checked and found as documented:** every route's authentication, constant-time compares (`secretMatches`,
`timingSafeEqual`), 503 when unconfigured, passcode in the body of both console decision routes, first decision wins,
no `"use server"`, no `dangerouslySetInnerHTML`, no raw SQL built from request data (the `*RawUnsafe` calls are in
operator CLIs and tests, with bound parameters), RLS on every table (the test reads `pg_class`, so it covers the
approval and ticket tables), workflows (`contents: read`, no `pull_request_target`, no `github.event.*` in `run:`;
the one input, the reconcile date, goes through an environment variable), `pnpm secrets:check`, `.env*` ignored.

**Production, read-only:** `/`, `/status`, `/api/health`, a 404 and `/go/fixed` carry the Content-Security-Policy,
`nosniff`, `Referrer-Policy` and a one-year HSTS; `/console/*` and `/api/hubspot/oauth/start` answer 401 with
`WWW-Authenticate: Basic`; `GET` on each `POST` route answers 405; `/api/spikes/queue` is 404; no error body showed a
stack or a path. The console's 503 (passcode unset) can't be seen on a deployment that has the passcode set. The
commit running was `a58ca13`.

**Fixed in the follow-up (same day, after review):**

| Finding                                                                  | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                   | Test                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `/api/sim/approvals` read its whole body before the size check           | bounded reader, 128 kB                                                                                                                                                                                                                                                                                                                                                                                                                | `test/sim-approvals.test.ts`                            |
| No limit on refused HubSpot deliveries                                   | `hubspot` route limit, 300 a minute, taken before the body is read and given back once the signature holds ([ADR 0012](../adr/0012-rate-limits.md))                                                                                                                                                                                                                                                                                   | `test/hubspot-webhook.test.ts`                          |
| CI never ran the audit                                                   | `pnpm audit --prod --audit-level high` in the `ci.yml` check job; a new advisory in what ships fails the PR until it is overridden or fixed                                                                                                                                                                                                                                                                                           | the step itself                                         |
| Actions pinned to major tags                                             | every `uses:` in all five workflows is a full commit SHA with a `# vX.Y.Z` comment (looked up with `gh api`, read only). Nothing updates them automatically: a bump is a manual edit                                                                                                                                                                                                                                                  | `grep` in the workflows                                 |
| No `Permissions-Policy`                                                  | camera, microphone, geolocation, payment, USB, serial, Bluetooth, HID, MIDI, motion sensors, display capture and XR denied for the page and its frames (`lib/security-headers.ts`). The capture script and forms use none; the browser tests, including the banner, the lead form with Cloudflare's dummy Turnstile keys and the Typeform embed, pass under it. A real Turnstile challenge on the deployed site hasn't been looked at | `test/security-headers.test.ts`, `e2e/security.spec.ts` |
| The fake helpdesk logged `error.message` and the request URL as received | `errorText`, and a path with no query and no ID (`logPath`)                                                                                                                                                                                                                                                                                                                                                                           | `apps/worker/test/helpdesk.test.ts`                     |

**Left on purpose:** git history holds local paths from commits before #33 (rewriting public history is the
owner's decision); `/api/health` names the deployed commit.

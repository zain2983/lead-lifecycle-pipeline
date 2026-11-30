# Phase 14, item 2: the security pass

- **Date:** 2026-12-01. **Branch:** `phase/14-security`, from `96cc803`. **Machine:** macOS, Node 26.5, Postgres 17
  in `llp-postgres-1`, database `security` on `localhost:5433`. Sim stayed stopped.
- **Everything ran locally.** No call to HubSpot, Meta, Google, Sim, Vercel or Supabase, and nothing was probed on
  the deployed site. Outside traffic: the npm registry (audit, one package), and Cloudflare Turnstile with its
  official dummy keys in the browser tests.
- **Result:** the controls are in the code and pass locally. **Not verified:** CI (nothing pushed), the migration on
  Supabase, and the behaviour on Vercel, including which address header the rate limiter sees there.

The write-up is [`docs/security/threat-model.md`](../../security/threat-model.md); the limiter's choice is
[ADR 0012](../../adr/0012-rate-limits.md).

## Gates

| Command                                                 | Result                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| `pnpm secrets:check`                                    | 931 tracked files, nothing found                            |
| `pnpm lint`                                             | passed                                                      |
| `pnpm exec turbo run typecheck --concurrency=2 --force` | 18 of 18 tasks                                              |
| `pnpm exec turbo run test --concurrency=2 --force`      | 18 of 18 tasks; 797 tests passed, 3 skipped (they need Sim) |
| `pnpm e2e` (`next build`, then Playwright)              | 15 passed, with `RATE_LIMIT_SCALE=100`                      |
| `pnpm db:validate`                                      | valid                                                       |

A one-off `git log --all -p` search for HubSpot keys, Google API keys and OAuth secrets, Meta and Sim tokens and
private key headers matched nothing. It did not search for database URLs.

## The built app, no secrets set

Real output of `curl` against `next start` on this machine:

```text
# next start, port 3100, database 'security'; ADMIN_PASSCODE, SIM_APPROVAL_SECRET, HUBSPOT_CLIENT_SECRET empty
GET /console/approvals -> 503
GET /console/dlq -> 503
GET /console/corrections -> 503
GET /api/hubspot/oauth/start -> 503
GET / -> 200
POST /api/console/approvals/x -> 503
POST /api/console/corrections/x -> 503
POST /api/sim/approvals -> 503
POST /api/webhooks/hubspot -> 503
POST /api/spikes/queue -> 404
POST /api/collect (text/plain, refused by the handler) x125, one address:
 120 415
   5 429
HTTP/1.1 429 Too Many Requests
retry-after: 53
{"status":"rejected","error":"rate_limited"}
```

## Dependencies

`pnpm audit --prod` before: 1 high (`effect` 3.20.0, GHSA-7589-6fvf-x4pw). After the override: `No known
vulnerabilities found`. `pnpm audit` (with dev dependencies) after: `2 vulnerabilities found`, `Severity: 2
moderate` (`minimatch` and `glob` under `@hubspot/cli`).

## Found and fixed along the way

- The OAuth callback accepted any `state` that matched a cookie the caller could set, for any portal.
- `/console/approvals` was public, with lead quotes and approvers' names.
- The new secrets check found five made-up database URLs in `packages/db/test/tls.test.ts`; they are marked.
- The first version of the redaction patterns took seconds on 100 kB of unbroken text (up to 23 s for one input).
  Measured, fixed by anchoring them to token starts (2 to 5 ms), and held by a test.

## Blocked on Zain

- `ADMIN_PASSCODE` on Vercel: without it the whole console, approvals included, and starting a HubSpot install
  answer 503.
- Remove `SPIKE_ROUTES` from Vercel if it is still there (nothing reads it now).

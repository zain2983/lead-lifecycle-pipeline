# 0012. Rate limits on public routes: a fixed window in Postgres

- **Status:** accepted (Phase 14). Tested locally; not yet run on Vercel
- **Date:** 2026-12-01

## Context

`/api/collect` writes rows for anyone who asks, and `/api/lead` calls Cloudflare and can write to the CRM. The
daily cap bounds accepted leads, not requests. The free database is small. Rules: $0, no new paid service.
Vercel runs many instances, so a counter in memory counts only its own.

## Options

1. **In-memory counter.** No cost per request, but each instance has its own count and a cold start resets it.
2. **A hosted key-value store or a firewall product.** Another account and another set of secrets, for what one
   table does. Vercel's firewall rules live in a dashboard, outside the repo and its tests.
3. **A fixed window in the Postgres we already have.** One upsert per request, shared by every instance.

## Decision

Option 3: table `rate_limit_window (route, client_hash, window_start, count)`, row-level security on,
`apps/web/lib/rate-limit.ts`. Over the limit: `429` with `Retry-After`.

| Bucket         | Routes                                           | Limit per client address |
| -------------- | ------------------------------------------------ | ------------------------ |
| `collect`      | `POST /api/collect`                              | 120 a minute             |
| `lead`         | `POST /api/lead`                                 | 10 per 10 minutes        |
| `console`      | `POST /api/console/approvals/*`, `corrections/*` | 10 a minute              |
| `oauth`        | `GET /api/hubspot/oauth/start`, `callback`       | 10 a minute              |
| `console_auth` | wrong Basic auth on `/console/*` (`proxy.ts`)    | 20 per 5 minutes         |
| `gohighlevel`  | refused `POST /api/webhooks/gohighlevel`         | 300 a minute             |
| `typeform`     | refused `POST /api/webhooks/typeform`            | 300 a minute             |
| `hubspot`      | refused `POST /api/webhooks/hubspot`             | 300 a minute             |

- **No limit** on the Sim approval notification (shared secret, 128 kB cap read as it arrives), or on `/api/health`, `/go/*` and the pixel stub, which touch no database.
- **The key is a hash.** HMAC-SHA256 over the route, the window and the address, keyed from `DATABASE_URL`, so
  no new secret. A stored row can't be turned back into an address without that secret, and two windows of one
  address don't match. IPv6 is counted by /64.
- **Retention: one day.** A request that opens a new window deletes older rows, and `pnpm ops sweep` does too.
- **The address** is `x-real-ip` on Vercel, which Vercel sets. Elsewhere it is `x-forwarded-for`, which a caller
  can forge: another host would need its own trusted header before relying on these limits.
- `RATE_LIMIT_SCALE` multiplies the limits off Vercel, for the browser tests.

`gohighlevel` ([ADR 0018](0018-gohighlevel.md)) is the exception among signed routes: every request is counted
before the signature check and given back when the signature holds, as `console_auth` does. Forgeries are
bounded; genuine deliveries aren't, unless more than the limit are in flight from one address at once.
`typeform` ([ADR 0020](0020-typeform.md)) works the same way, and so does `hubspot` (QA pass 2, 2026-12-01): the
count is taken before the body is read and given back once the signature holds, so genuine deliveries are
bounded only by more than 300 in flight a minute from one address.

`console_auth` (added 2026-12-01) counts an attempt before the passcode is compared and takes it back when it was
right, so concurrent guesses are bounded too; once spent, the right passcode waits as well. A request with no
credentials isn't counted. If the count can't be kept, the console answers 503.

## Consequences

- A fixed window lets up to twice the limit through around a boundary. Accepted for its one-statement cost.
- Every request over the limit still costs one database write. This bounds what a caller can store, not what a
  flood costs in function time or connections.
- Many addresses get many budgets: there is no global ceiling, because one would let a single flood close the
  public form to everyone. `LEAD_DAILY_CAP` is the global bound for leads; sessions have none.
- If the database is down the limiter throws and the route fails, as it would have anyway.
- The migration must be applied before the code serves traffic. `migrate.yml` and Vercel's deploy race; until the
  table exists these routes answer 500.

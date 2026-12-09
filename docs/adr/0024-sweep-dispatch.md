# 0024. Supabase's scheduler starts the sweeper

- **Status:** accepted; built, **not live**. It needs the merge (which applies the migration) and then the token below.
  Until both, only GitHub's schedule starts the sweeper
- **Date:** 2026-12-09
- **Versions:** on the hosted project, `pg_cron` 1.6.4 and `pg_net` 0.20.4 (available, not yet installed on 9
  December), `supabase_vault` 0.3.2

## Problem

Queued sends wait for `ops sweep --once` in `sweeper.yml`. Its schedule asks for every 10 minutes; GitHub ran it a
median of 7 hours apart (shortest 54 minutes, longest 21.5 hours; 29 November to 8 December 2026). The Sentry
monitor `ops-sweep` declared every 10 minutes, so it could only report missed runs.

## Options ($0 each)

- **A.** Leave it: nothing new to secure, hours of delay.
- **B.** Supabase `pg_cron` + `pg_net` call GitHub's `workflow_dispatch`: no new vendor, one GitHub token in Vault.
- **C.** A free external cron makes the same call: simplest, but a third party holds the token.
- **D.** Drain in `after()` on Vercel: seconds, but ad and CRM secrets move into the web runtime (against ADR 0002).

## Decision: B

Migration `20261209000000_sweep_dispatch`:

- does nothing where `pg_cron` and `pg_net` are not both available (local and CI Postgres);
- installs them, and creates `ops_private.dispatch_sweeper()`, which reads the Vault secret
  `github_sweep_dispatch_token` and, only if it exists, posts `{"ref":"main"}` to
  `.../actions/workflows/sweeper.yml/dispatches`;
- schedules it as the job `sweep-dispatch`, `2-59/10 * * * *` (five minutes off GitHub's `7-59/10`). Scheduling the
  same name again replaces the job.

The owner and repository are **constants in the function**: they are public, change almost never, and a setting
would be one more thing that can be wrong. A fork or a rename needs a new migration.

GitHub's schedule stays as the fallback. Dispatched runs skip the daily keep-alive steps, as `daily` defaults to
false. A run takes about 45 s and the repository is public, so Actions minutes cost nothing.

### The Sentry monitor

The repository variable `SWEEP_DISPATCH` tells `ops sweep` which schedule to declare. Sentry updates the monitor from
the next check-in.

| `SWEEP_DISPATCH` | Crontab (UTC)     | Margin   | "Missed" means                      |
| ---------------- | ----------------- | -------- | ----------------------------------- |
| unset (default)  | `0 * * * *`       | 1440 min | no sweep for 24 to 25 hours         |
| `pg_cron`        | `2-59/10 * * * *` | 15 min   | no sweep for about 15 to 25 minutes |

The longest measured gap, 21.5 hours, is inside the first. Sentry recommends a margin no longer than the interval;
here it is longer on purpose, because a daily crontab would allow anything from one to two days. Sentry accepts up to
40320 minutes (`MAX_MARGIN` in its source, read 9 December).

## Security

- **Token:** fine-grained, this repository only, **Actions: read and write** (plus the Metadata read GitHub adds),
  90-day expiry. It cannot read or change code or read secrets. It **can** start any workflow that allows manual
  runs (including `migrate` and `reconcile`, which use production secrets, with code from an existing branch or tag),
  and cancel, re-run, disable and delete runs and logs.
- **At rest:** Supabase Vault, encrypted. Never in git, a variable or a workflow.
- **Who can read it:** database roles that can select `vault.decrypted_secrets` (`postgres` and `service_role` on
  Supabase's image), so anyone with the database password, the secret key through SQL, or dashboard access. The
  function is `SECURITY INVOKER`, in a schema the Data API does not serve, with `execute` revoked from `PUBLIC`,
  `anon` and `authenticated`.
- **In flight:** `pg_net` keeps the request, `Authorization` header included, in `net.http_request_queue` until its
  worker sends it (seconds; longer if the worker is stopped). On Supabase's image (17.6.1.016, `pg_net` 0.19.5)
  **every role can select that table**. Checked on production after the first deploy (9 December): both tables'
  ACL is `=arwdDxtm/supabase_admin`, a grant to `PUBLIC` by Supabase's own admin role. The migration's `REVOKE ... FROM
  anon, authenticated` therefore changes nothing: those roles hold no grant of their own, and `postgres` cannot revoke
  `supabase_admin`'s. What keeps the header private is reach, checked the same day with the public key:
  - `anon` and `authenticated` cannot log in;
  - the Data API answers `Accept-Profile: net` with 406 `PGRST106`, "Only the following schemas are exposed: public,
    graphql_public";
  - `/graphql/v1` answers "pg_graphql extension is not enabled".

  So: never add `net` to the exposed schemas, and re-check reach if GraphQL is ever enabled. `net._http_response` keeps GitHub's answers (not
  our headers) for 6 hours.
- **Rotation:** create a new token, replace the secret's value in Vault, delete the old token in GitHub. An expired
  token gets 401 and sweeps fall back to GitHub's schedule; with `SWEEP_DISPATCH=pg_cron`, Sentry reports it.

## Turning it on (once, after the merge)

1. **Token.** GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**. Name `sweep-dispatch`; resource owner: the repository's owner;
   expiration 90 days (note the date); **Only select repositories** → `lead-lifecycle-pipeline`; **Repository
   permissions** → **Actions: Read and write**, nothing else. **Generate token** and copy it.
2. **Vault.** [Supabase dashboard](https://supabase.com/dashboard/project/_/integrations/vault/overview) → the
   project → **Integrations** → **Vault** → **Secrets** → **Add new secret**. Name
   `github_sweep_dispatch_token`; **Secret value**: the token; **Add secret**.
3. **Check** after 10 to 15 minutes. In the SQL editor,
   `select status_code, error_msg, created from net._http_response order by created desc limit 3;` should show 200,
   and Actions → `sweeper` should list `workflow_dispatch` runs about 10 minutes apart.
4. **Only then,** GitHub → the repository → **Settings** → **Secrets and variables** → **Actions** → **Variables** →
   **New repository variable**: `SWEEP_DISPATCH` = `pg_cron`.

The vault clicks are from Supabase Studio's source (9 December); its [Vault guide](https://supabase.com/docs/guides/database/vault)
names no menu path.

## Turning it off

`select cron.unschedule('sweep-dispatch');`, delete the Vault secret, delete the token in GitHub, and delete the
`SWEEP_DISPATCH` variable. The migration does not run again, so the job stays off.

## Verification

- Local and CI Postgres: the migration succeeds and creates nothing; the function runs against stand-ins for `vault`
  and `net` (`packages/db/test/sweep-dispatch.test.ts`). `prisma migrate diff` shows no difference.
- `supabase/postgres:17.6.1.016` in a container with **no network**: applied as `postgres`, applied again (one job),
  applied with both extensions already enabled, one real `pg_cron` run of the function (the request failed to resolve
  the host, as intended), and `cron.unschedule`. This found that `CREATE EXTENSION IF NOT EXISTS pg_cron` fails there
  when the extension already exists, so the migration checks `pg_extension` first.
- **Not verified until production:** the hosted migration, `pg_net` 0.20.4 and its grants, GitHub accepting the
  request, the real cadence, and the monitor in Sentry.

## Consequences

- Delay becomes about 10 minutes plus the run's start, if GitHub starts dispatched runs promptly (they do not use the
  schedule queue; not measured at this rate).
- `cron.job_run_details` grows by about 144 rows a day and nothing purges it.
- The concurrency group keeps one waiting run. A newer one replaces it, so a daily keep-alive run that is waiting
  behind a sweep can, rarely, be dropped; the next day's runs it.
- GitHub disables a workflow's schedule after 60 days without repository activity. Whether a dispatch is still
  accepted then is untested.

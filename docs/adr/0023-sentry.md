# 0023. Sentry: errors, traces and logs for the web app and the worker

- **Status:** accepted; built and **run locally** against two Sentry projects (a free account). Production needs the
  Vercel and Actions variables listed below; nothing is deployed with it yet
- **Date:** 2026-12-03
- **Versions:** `@sentry/nextjs` 11.23.0 (web), `@sentry/node` 11.23.0 (worker, `ops`); both pinned in the
  workspace catalog

## Decision

One Sentry project per app (`lead-lifecycle-web`, `lead-lifecycle-worker`), each with its own DSN. An app's SDK is
**off while its DSN is unset** (CI, tests, a fresh clone): `sentrySettings()` returns nothing, no `init` runs, no
tracer starts, and `captureRequestError`, `captureException` and the rest are no-ops.

### What is captured

| Signal        | Web                                                                  | Worker and `ops`                                                                   |
| ------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Errors        | server (`onRequestError`), browser, `global-error.tsx`, edge         | uncaught errors, every failing queue handler (tags: queue, job ID), a failed sweep |
| Traces        | our own spans (below), plus the browser's page loads and navigations | our own spans, including pg-boss's `send` / `process`                              |
| Logs          | `console.info/warn/error` on the server, `warn/error` in the browser | `console.info/warn/error`, which is how `logLine` writes                           |
| Cron monitors | none                                                                 | `ops sweep`, `ops reconcile`, `ops retention` (below)                              |

**Not captured:** Session Replay (never installed: no `replayIntegration`, no replay sample rate), the user
feedback widget, profiling, application metrics, tunnelling. Plain `console.log` (reports, sweep summaries) is not
sent as a log.

### Personal data

Version 11 of the SDK has no `sendDefaultPii`; `dataCollection` replaced it and its defaults collect user fields,
cookies, headers, request and response bodies, query strings, database query data, queue job arguments and local
variables. `DATA_COLLECTION` (`packages/telemetry/src/sentry.ts`) switches every category off, in all four inits.
On the server and the worker every event and log also passes through `redactText`, the filter the logs and spans
use (`scrubEvent`, `scrubLog`); the browser bundle does not import it (it would pull `@repo/core` and zod into every
page), and a browser error message is whatever our own code or React wrote. What the SDK still sends: the error
message and stack, the route, the status, the release and environment. Sentry itself derives a coarse location from
the connection, so the project setting "Prevent Storing of IP Addresses" should be on (a Sentry-side switch, not
set here).

### How it sits next to OpenTelemetry (ADR 0022)

Our `NodeTracerProvider` stays the only provider in each process. Sentry is started **after** it with
`enableOpenTelemetrySetup: false` and `openTelemetryIntegration()`, which ties errors and logs to the active trace.
`startTelemetry({ sentry })` adds a second OTLP exporter on the same provider, pointed at
`Sentry.getOtlpTracesEndpoint(dsn)`, next to `OTEL_EXPORTER_OTLP_ENDPOINT` if that is set. So the spans, the
redaction (`spanAttributes`) and the queue's trace propagation are unchanged and reach Sentry as they are. This is
the "own OpenTelemetry pipeline" setup in Sentry's docs. Rejected: letting Sentry own the provider (the Next.js
default), because ADR 0022's sampler, `redact()` on every attribute and pg-boss context propagation would then run
on a provider we don't control. Consequence: Sentry's own request spans are off, so the browser's trace and the
server's trace are separate traces (the server reads W3C `traceparent`, the browser sends `sentry-trace`).

### Sample rates and environment

Decided in one place, `traceRatioFor()` in `packages/telemetry/src/sentry.ts`: **1.0 when the environment is
`development`, 0.1 otherwise**. The environment is `SENTRY_ENVIRONMENT`, else Vercel's `VERCEL_ENV`, else
`production` when `NODE_ENV` is, else `development`. On the server it is the root sampler's ratio
(`OTEL_TRACES_SAMPLER_ARG` still wins); in the browser it is `tracesSampleRate`. `release` is
`VERCEL_GIT_COMMIT_SHA` (Vercel) or `GITHUB_SHA` (Actions), and the source-map upload uses the same value.

### Cron monitors

`ops sweep`, `ops reconcile` and `ops retention` (`17 6 * * *` for the last two), UTC like the workflows, each
checking in as `in_progress`, then `ok` (exit 0) or `error`. The schedule, margin and maximum runtime travel with the
check-in, so Sentry creates and updates the monitor from the runs and nothing is configured in its UI.

`ops-sweep` declares what really starts the sweeper ([ADR 0024](0024-sweep-dispatch.md)):

- **`SWEEP_DISPATCH` unset (today):** only GitHub's schedule, which ran a median of 7 hours apart (longest 21.5). The
  monitor is `0 * * * *` with a 1440-minute margin: missed after 24 to 25 hours without a sweep.
- **`SWEEP_DISPATCH=pg_cron`** (set once the database job is seen starting runs): `2-59/10 * * * *`, 15-minute margin.

They run only outside `development`: a laptop run is not a schedule, and an environment that stops checking in
raises a "missed" alert. `ops reconcile` used to check in over HTTP (`SENTRY_CRON_URL`); while a monitor is active it
no longer does, so one run is never two check-ins. With no DSN, `SENTRY_CRON_URL` works exactly as before. The daily
`hs:ping` keep-alive step has no monitor (it is not an `ops` command).

### Source maps

`withSentryConfig` uploads only when `SENTRY_AUTH_TOKEN` is set at build time; `SENTRY_ORG` and `SENTRY_PROJECT` come
from the environment too, so no account name is in git. Without the token the build produces no source maps for
the browser and prints nothing.

## Production needs

Vercel: `SENTRY_DSN_WEB` (build and run time), and for readable stack traces `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`,
`SENTRY_PROJECT`. GitHub Actions secret `SENTRY_DSN_WORKER` (the workflows already set `SENTRY_ENVIRONMENT:
production`). Sentry project settings: prevent storing IP addresses; alert rules for the monitors.

## Consequences

- The CSP `connect-src` gains the DSN's ingest origin, only when the DSN is set.
- A failing queue handler is reported on every attempt, so a rate-limited job retried five times is five events in
  one issue.
- 11.23.0 was under pnpm's minimum release age when added; the exception list in `pnpm-workspace.yaml` can go once
  it has aged.

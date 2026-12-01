# OpenTelemetry traces: local evidence

Decision: [ADR 0022](../../adr/0022-opentelemetry-traces.md). **Nothing was exported off this machine and no
hosted backend account exists.** All data is synthetic; the platforms are in-process fakes.

## How it was produced (2026-12-02)

```sh
pnpm db:up && pnpm trace:up
pnpm trace:local        # trace 38af52d0235ea49343b754ad38634fb0
cd apps/web && npx tsx scripts/trace-screenshot.ts <traceId> ../../docs/evidence/otel/sale-trace.png
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 next dev; curl -X POST localhost:3100/api/lead -d '{}'
pnpm trace:down
```

## What it shows

- `sale-trace.png`: Jaeger's view of one sale, 35 spans in one trace over 193 ms: the request span, the job sent and
  processed on `conversion-record` (two HubSpot reads), fan-out, then `conversion-google` and `conversion-meta`, each
  with `delivery.deliver`, `routing.decide`, `ledger.claim`, ledger transactions and `destination.send`.
- The `web` service in the same Jaeger: `POST /api/lead` (Next's span), our `route lead` span inside it with status
  503 (`form_not_configured`: no Turnstile keys locally, a real answer, not a success) and Next's route-loading
  spans. A real lead submission was not traced.
- Test: `packages/destinations/delivery/test/trace.test.ts` runs a change through the real queues to the fake Meta
  and asserts one trace ID, the expected spans, the producer-to-consumer parentage, and no personal data in any
  span name, attribute, status or event.

## Not proven

- **The first span of the sale is made by the script**, standing in for the HTTP request: the webhook and lead
  routes weren't driven end to end with a signature or Turnstile token.
- **Grafana Cloud** (or any hosted OTLP backend): no account; auth headers, TLS and limits untested.
- **Sampling at volume**, and the cost of the extra spans and of the exporter's batching, were not measured.
- **Vercel:** the web app was traced under `next dev`, not on a deployment; short-lived functions may drop spans
  unflushed.
- A retry or replay starts a new trace; it isn't linked to the first attempt.

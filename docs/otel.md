# Traces on your machine

Tracing is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set ([ADR 0022](adr/0022-opentelemetry-traces.md)).

```sh
pnpm db:up && pnpm trace:up        # Postgres, the OpenTelemetry Collector (:4318) and Jaeger (:16686); memory only
pnpm trace:local                   # one synthetic sale through the real queues, fake platforms; prints a Jaeger URL
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm dev            # the web app, traced
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm --filter @repo/worker start:conversions
pnpm trace:down
```

Open http://localhost:16686, pick the service (`web`, `worker`, `conversions-worker`) and a trace. A sale is
`route …` → `send conversion-record` → `process conversion-record` (HubSpot read, fan-out) → `send conversion-meta`
→ `process conversion-meta` → `delivery.deliver` → `routing.decide`, `ledger.claim`, `destination.send meta`.
Find a record's trace from a log line: it carries `trace_id`.

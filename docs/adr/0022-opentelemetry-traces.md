# 0022. OpenTelemetry traces: one sale, one trace

- **Status:** accepted; built and run **locally only**. No Grafana Cloud (or any hosted backend) account exists and
  nothing has been exported off this machine
- **Date:** 2026-12-02
- **Versions:** `@opentelemetry/api` 1.10.0, `sdk-trace-node` and `sdk-trace-base` 2.12.0, `exporter-trace-otlp-http`
  0.301.2, `resources` 3.1.1, `core` 2.12.0; pg-boss 12.40.0's built-in tracing; Next.js 16's built-in request spans;
  local Collector `otel/opentelemetry-collector` 0.166.0 and Jaeger 2.18.0

## Context

A lead crosses the form or a webhook, two queues, the worker, routing, the ledger and up to four platform APIs. The
ledger says what happened; it doesn't say where the time went or where a record sat. Logs are per process and have
no common key.

## Decision

### SDK and switch

`packages/telemetry` (`@repo/telemetry`) starts a `NodeTracerProvider` with OTLP/HTTP export, once per process
(`startTelemetry`), from `apps/web/instrumentation.ts` and the two worker entry points. **It does nothing unless
`OTEL_EXPORTER_OTLP_ENDPOINT` is set**: without an SDK every call into `@opentelemetry/api` is a no-op, so tests and
Vercel run as before. Headers for a hosted backend use the standard `OTEL_EXPORTER_OTLP_HEADERS`.

### What is a span

| Span                                                  | From                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------- |
| the HTTP request, `route <name>`                      | Next's own request spans, and `guarded()` around every API route       |
| `send <queue>` / `process <queue>`                    | pg-boss's tracing (producer and consumer spans)                        |
| `delivery.deliver`                                    | one destination's delivery of one conversion event                     |
| `routing.decide`, `ledger.claim`                      | the routing decision (with its outcome and reason code), the row claim |
| `db.transaction ledger`                               | each ledger transaction                                                |
| `destination.send meta`/`google`/`microsoft`/`tiktok` | the call to the platform (client span): status only                    |
| `hubspot.request`                                     | each HubSpot API call, with the path's IDs and query removed           |

### How context crosses the queue

pg-boss is told to store the sender's context on the job (`openTelemetry.propagateContext`, with a
`W3CTraceContextPropagator`, so only the trace and span IDs are stored, never baggage). The worker's `process` span
continues the same trace. This replaced a first version that put a `_trace` key in the job's data: pg-boss's own
column leaves job data (and every parser of it) untouched. A job sent with no active trace (a sweep, a retry, a
replay) starts a trace of its own; a retry therefore is a new trace, not a child of the first attempt. Spans made by
the queue's maintenance (`complete`, internal `send`s of follow-up jobs) join the trace of the job that made them.

### Sampling

Head sampling by ratio on new traces (`OTEL_TRACES_SAMPLER_ARG`, default 1), and a trace that arrives sampled is
always followed (`ParentBased`). At this project's volume everything is kept. What a ratio does to a sale whose
spans are split across processes at real volume has not been measured.

### What never goes in an attribute

IDs, counts, states and reason codes only: queue names, job and conversion-event IDs, destination names,
`routing.outcome`, HTTP method, status code and a path template. Never an email, phone, name, token, click ID, IP, user
agent, request or response body or free text a person wrote. Every attribute goes through `redact()`
(`spanAttributes`), every failure message through `errorText()`, and a thrown error's message is never recorded
as-is. Log lines gain `trace_id` and `span_id` while a span is active (`logLine`). A test runs a sale through the real
queues and asserts, over every exported span, that no name, attribute or event changes under `redactText` and none
contains the synthetic lead's email, phone or click IDs. `redact()` can't find a name in free text, so the rule
stays: no free text from a person in a span.

## Consequences

- A hosted backend is a variable change plus its headers, but **it is untested**; the exporter's endpoint is the only
  new egress (threat model, "Traces").
- Each job and each ledger transaction adds a span; the cost at volume is unmeasured.
- Rejected: the Collector in production (nothing to run it on at $0), putting trace context in job data.

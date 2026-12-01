import {
  type Attributes,
  type Context,
  context,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { errorText, redact } from "@repo/core";

/**
 * Tracing helpers (docs/adr/0022-opentelemetry-traces.md). Without an SDK registered (no
 * `OTEL_EXPORTER_OTLP_ENDPOINT`), every call here is a no-op from `@opentelemetry/api`.
 *
 * What goes in a span attribute: IDs, counts, states and reason codes. Never an email, phone, name, token,
 * click ID or request body. `spanAttributes` passes everything through `redact()` as a second guard.
 */

export const TRACER_NAME = "lead-lifecycle-pipeline";

const tracer = () => trace.getTracer(TRACER_NAME);

export type SpanAttributes = Record<string, string | number | boolean | undefined | null>;

/** Primitive attributes only, redacted, with empty values dropped. */
export function spanAttributes(attributes: SpanAttributes = {}): Attributes {
  const safe = redact(attributes) as SpanAttributes;
  return Object.fromEntries(
    Object.entries(safe).filter(([, value]) => value !== undefined && value !== null),
  ) as Attributes;
}

export interface SpanOptions {
  kind?: "internal" | "client" | "producer" | "consumer" | "server";
  /** Run under this context instead of the active one (a job's restored parent). */
  parent?: Context;
}

const KINDS = {
  internal: SpanKind.INTERNAL,
  client: SpanKind.CLIENT,
  producer: SpanKind.PRODUCER,
  consumer: SpanKind.CONSUMER,
  server: SpanKind.SERVER,
} as const;

/**
 * Run `work` in a new span. A throw is recorded as the error's redacted text (never its raw message) and
 * rethrown. `work` may set more attributes on the span it is given.
 */
export async function withSpan<T>(
  name: string,
  attributes: SpanAttributes,
  work: (span: Span) => Promise<T> | T,
  options: SpanOptions = {},
): Promise<T> {
  return tracer().startActiveSpan(
    name,
    { kind: KINDS[options.kind ?? "internal"], attributes: spanAttributes(attributes) },
    options.parent ?? context.active(),
    async (span) => {
      try {
        return await work(span);
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: errorText(error, 200) });
        span.setAttribute("error.type", error instanceof Error ? error.name : "Error");
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/** Add attributes to the active span, if there is one. */
export function annotate(attributes: SpanAttributes): void {
  trace.getActiveSpan()?.setAttributes(spanAttributes(attributes));
}

/** The active trace and span IDs, for a log line. Empty when nothing is being traced. */
export function traceFields(): { trace_id?: string; span_id?: string } {
  const span = trace.getActiveSpan()?.spanContext();
  return span && trace.isSpanContextValid(span)
    ? { trace_id: span.traceId, span_id: span.spanId }
    : {};
}

/**
 * pg-boss's own tracing, switched on for every instance (docs/adr/0022). It makes a `send` span for each job
 * sent and a `process` span for each handled, and with `propagateContext` stores the sender's trace context
 * on the job so the worker's span continues the trace. Only the W3C trace ID and span ID are stored, never
 * baggage. A no-op until an SDK is registered.
 */
export const bossOpenTelemetry = {
  enabled: true,
  propagateContext: true,
  propagator: new W3CTraceContextPropagator(),
} as const;

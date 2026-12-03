import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
  TraceIdRatioBasedSampler,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { loadEnv } from "@repo/core";

export interface TelemetryOptions {
  /** Shown as `service.name`: `web`, `worker`, `conversions-worker`. */
  service: string;
  env?: Record<string, string | undefined>;
  /** Tests: export through this instead of OTLP, and trace regardless of the endpoint. */
  exporter?: SpanExporter;
  /**
   * Also send every sampled span to Sentry's OTLP endpoint (`Sentry.getOtlpTracesEndpoint(dsn)`), next to
   * whatever `OTEL_EXPORTER_OTLP_ENDPOINT` names. This provider stays the only one in the process
   * (docs/adr/0023-sentry.md). Tracing then runs even without `OTEL_EXPORTER_OTLP_ENDPOINT`.
   */
  sentry?: { url: string; headers: Record<string, string> };
  /** The head-sampling ratio when `OTEL_TRACES_SAMPLER_ARG` is unset. Default 1. */
  defaultRatio?: number;
}

export interface Telemetry {
  enabled: boolean;
  shutdown(): Promise<void>;
}

let started: Telemetry | undefined;

/**
 * Start tracing, once per process. Off (returns `enabled: false`, registers nothing) unless
 * `OTEL_EXPORTER_OTLP_ENDPOINT` is set. The exporter reads the standard `OTEL_EXPORTER_OTLP_*` variables
 * (endpoint, headers); `OTEL_TRACES_SAMPLER_ARG` (0..1, default 1) is the head-sampling ratio of new traces,
 * and a job or request that arrives with a sampled parent is always followed.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  if (started) return started;
  const env = loadEnv(["otel"], options.env ?? process.env);
  if (!options.exporter && !options.sentry && !env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    return { enabled: false, shutdown: async () => {} };
  }
  const ratio = Number(env.OTEL_TRACES_SAMPLER_ARG ?? options.defaultRatio ?? "1");
  const processors: SpanProcessor[] = [];
  if (options.exporter) processors.push(new SimpleSpanProcessor(options.exporter));
  else if (env.OTEL_EXPORTER_OTLP_ENDPOINT)
    processors.push(new BatchSpanProcessor(new OTLPTraceExporter()));
  if (options.sentry) {
    processors.push(
      new BatchSpanProcessor(
        new OTLPTraceExporter({ url: options.sentry.url, headers: options.sentry.headers }),
      ),
    );
  }
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": options.service }),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(Number.isFinite(ratio) ? ratio : 1),
    }),
    spanProcessors: processors,
  });
  provider.register();
  started = {
    enabled: true,
    shutdown: async () => {
      await provider.shutdown();
      started = undefined;
    },
  };
  return started;
}

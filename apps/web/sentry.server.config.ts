import { startTelemetry } from "@repo/telemetry/node";
import { DATA_COLLECTION, sentrySettings } from "@repo/telemetry/sentry";
import { scrubEvent, scrubLog } from "@repo/telemetry/sentry-scrub";
import * as Sentry from "@sentry/nextjs";

// One tracer provider per process: ours (ADR 0022). Sentry's own OpenTelemetry setup is off, and our provider
// exports its sampled spans to Sentry's OTLP endpoint next to any `OTEL_EXPORTER_OTLP_ENDPOINT`. Sentry is
// initialised after it, so `openTelemetryIntegration` finds the provider and ties errors to the active trace.
// Nothing is started or sent while `SENTRY_DSN_WEB` is unset.
const settings = sentrySettings(process.env.SENTRY_DSN_WEB, process.env);
const otlp = settings ? Sentry.getOtlpTracesEndpoint(settings.dsn) : undefined;
startTelemetry({ service: "web", sentry: otlp, defaultRatio: settings?.traceRatio });

if (settings) {
  Sentry.init({
    dsn: settings.dsn,
    environment: settings.environment,
    release: settings.release,
    dataCollection: DATA_COLLECTION,
    enableOpenTelemetrySetup: false,
    integrations: [
      Sentry.openTelemetryIntegration(),
      // Our `logLine` JSON lines (already redacted) and warnings and errors become Sentry logs.
      Sentry.consoleLoggingIntegration({ levels: ["info", "warn", "error"] }),
    ],
    beforeSend: scrubEvent,
    beforeSendLog: scrubLog,
  });
}

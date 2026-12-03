// Sentry for the worker and the `ops` commands (docs/adr/0023-sentry.md). Call `startObservability` first
// thing in an entry point, after `loadRootEnvFile()`: it starts our OpenTelemetry tracer (ADR 0022) and then
// Sentry on top of it. With `SENTRY_DSN_WORKER` unset the SDK stays off and nothing is sent.

import type { QueueHandlers } from "@repo/queue";
import { startTelemetry, type Telemetry } from "@repo/telemetry/node";
import { DATA_COLLECTION, type SentrySettings, sentrySettings } from "@repo/telemetry/sentry";
import { scrubEvent, scrubLog } from "@repo/telemetry/sentry-scrub";
import * as Sentry from "@sentry/node";

export interface Observability {
  telemetry: Telemetry;
  /** Undefined while no DSN is set. */
  settings: SentrySettings | undefined;
  /** Send what is queued and stop. Call before the process exits. */
  shutdown(): Promise<void>;
}

export function startObservability(
  service: string,
  env: Record<string, string | undefined> = process.env,
): Observability {
  const settings = sentrySettings(env.SENTRY_DSN_WORKER, env);
  // One tracer provider per process: ours. Sentry's own OpenTelemetry setup is off, and our provider also
  // exports its sampled spans to Sentry's OTLP endpoint.
  const otlp = settings ? Sentry.getOtlpTracesEndpoint(settings.dsn) : undefined;
  const telemetry = startTelemetry({
    service,
    env,
    sentry: otlp,
    defaultRatio: settings?.traceRatio,
  });
  if (settings) {
    Sentry.init({
      dsn: settings.dsn,
      environment: settings.environment,
      release: settings.release,
      serverName: service,
      dataCollection: DATA_COLLECTION,
      enableOpenTelemetrySetup: false,
      integrations: [
        Sentry.openTelemetryIntegration(),
        // Our `logLine` JSON lines, already redacted, and warnings and errors. Plain `console.log` (reports,
        // sweep summaries) is not sent.
        Sentry.consoleLoggingIntegration({ levels: ["info", "warn", "error"] }),
      ],
      beforeSend: scrubEvent,
      beforeSendLog: scrubLog,
    });
    Sentry.setTag("service", service);
  }
  return {
    telemetry,
    settings,
    shutdown: async () => {
      await telemetry.shutdown();
      await Sentry.close(5_000);
    },
  };
}

/**
 * Each handler reports what it throws, with the queue and job ID as tags, then rethrows so the queue retries
 * or dead-letters it as before. A no-op while the SDK is off.
 */
export function captureJobErrors(handlers: QueueHandlers): QueueHandlers {
  return Object.fromEntries(
    Object.entries(handlers).map(([queue, handler]) => [
      queue,
      async (job: Parameters<typeof handler>[0]) => {
        try {
          return await handler(job);
        } catch (error) {
          Sentry.captureException(error, { tags: { queue }, extra: { jobId: job.id } });
          throw error;
        }
      },
    ]),
  );
}

export { Sentry };

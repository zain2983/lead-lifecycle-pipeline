import * as Sentry from "@sentry/nextjs";

/**
 * Next calls this once when the server starts. The Node runtime starts our OpenTelemetry tracer (ADR 0022) and
 * then Sentry on top of it (ADR 0023); the edge runtime, which this app doesn't use, gets Sentry's errors only.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config.ts");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config.ts");
}

/** Errors from Server Components, route handlers and the proxy. A no-op while no DSN is set. */
export const onRequestError = Sentry.captureRequestError;

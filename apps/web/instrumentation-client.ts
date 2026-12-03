import { DATA_COLLECTION, traceRatioFor } from "@repo/telemetry/sentry";
import * as Sentry from "@sentry/nextjs";

// The browser. next.config.ts inlines the DSN and the environment at build time from `SENTRY_DSN_WEB` and
// `SENTRY_ENVIRONMENT`/`VERCEL_ENV`; unset, the SDK is off. Errors, tracing and logs only: no Session Replay,
// no user feedback widget (ADR 0023). `DATA_COLLECTION` (the v11 replacement for `sendDefaultPii: false`) keeps user fields, IP addresses and cookies out.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const environment = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? "development";

if (dsn) {
  Sentry.init({
    dsn,
    environment,
    dataCollection: DATA_COLLECTION,
    tracesSampleRate: traceRatioFor(environment),
    integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

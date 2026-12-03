import { DATA_COLLECTION, sentrySettings } from "@repo/telemetry/sentry";
import * as Sentry from "@sentry/nextjs";

// No route or the proxy runs on the edge runtime (Next 16's proxy is Node), so this only keeps a future edge
// route from losing its errors. Errors only; the same switch and the same PII setting as the server.
const settings = sentrySettings(process.env.SENTRY_DSN_WEB, process.env);
if (settings) {
  Sentry.init({
    dsn: settings.dsn,
    environment: settings.environment,
    release: settings.release,
    dataCollection: DATA_COLLECTION,
  });
}

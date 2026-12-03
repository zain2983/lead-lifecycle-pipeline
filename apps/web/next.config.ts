import path from "node:path";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security-headers.ts";

const ingestOrigin = (dsn: string | undefined) => {
  try {
    return dsn ? new URL(dsn).origin : undefined;
  } catch {
    return undefined;
  }
};

// Next reads .env files only from apps/web, so load the repo-root .env here (the same pattern as
// packages/db/prisma.config.ts). Variables already set in the environment win. Don't import
// @repo/core/dotenv instead: it made Turbopack trace the whole repo.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, "../../.env"));
} catch {
  // No .env file (CI, Vercel): the variables come from the environment.
}

// The browser SDK can't read the server's environment, so its DSN and environment are inlined at build time
// (docs/adr/0023-sentry.md). Both are public by design: a DSN only lets a client send events.
const sentryDsn = process.env.SENTRY_DSN_WEB?.trim() || undefined;
const sentryEnvironment =
  process.env.SENTRY_ENVIRONMENT?.trim() ||
  process.env.VERCEL_ENV?.trim() ||
  (process.env.NODE_ENV === "production" ? "production" : "development");
const sentryIngest = ingestOrigin(sentryDsn);
const sentryRelease = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || undefined;

const config: NextConfig = {
  env: {
    ...(sentryDsn
      ? { NEXT_PUBLIC_SENTRY_DSN: sentryDsn, NEXT_PUBLIC_SENTRY_ENVIRONMENT: sentryEnvironment }
      : {}),
  },
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: [
    "@repo/agent-runtime",
    "@repo/capture",
    "@repo/core",
    "@repo/corrections",
    "@repo/crm-gohighlevel",
    "@repo/crm-hubspot",
    "@repo/db",
    "@repo/delivery",
    "@repo/dest-google-datamanager",
    "@repo/dest-meta-capi",
    "@repo/dest-microsoft-ads",
    "@repo/dest-tiktok-events",
    "@repo/identity",
    "@repo/queue",
    "@repo/synthetic",
    "@repo/telemetry",
  ],
  serverExternalPackages: [
    "pg",
    "pg-boss",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/sdk-trace-node",
  ],
  // `next dev` only: the demo's second domain locally is this other name of the same server.
  allowedDevOrigins: ["127.0.0.1"],
  typedRoutes: true,
  poweredByHeader: false,
  headers: async () => [
    {
      source: "/:path*",
      headers: securityHeaders({
        development: process.env.NODE_ENV === "development",
        production: process.env.VERCEL_ENV === "production",
        extraConnect: sentryIngest ? [sentryIngest] : [],
        gtm: Boolean(process.env.GTM_CONTAINER_ID?.trim()),
      }),
    },
  ],
};

// Source maps are uploaded only when SENTRY_AUTH_TOKEN is set at build time (Vercel, once the token is added);
// SENTRY_ORG and SENTRY_PROJECT come from the environment too, so no account name is in git. Without the
// token nothing is uploaded and the build prints no warning about it.
export default withSentryConfig(config, {
  authToken: process.env.SENTRY_AUTH_TOKEN,
  release: sentryRelease ? { name: sentryRelease } : undefined,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
});

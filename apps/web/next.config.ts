import path from "node:path";
import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security-headers.ts";

// Next reads .env files only from apps/web, so load the repo-root .env here (the same pattern as
// packages/db/prisma.config.ts). Variables already set in the environment win. Don't import
// @repo/core/dotenv instead: it made Turbopack trace the whole repo.
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, "../../.env"));
} catch {
  // No .env file (CI, Vercel): the variables come from the environment.
}

const config: NextConfig = {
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
      }),
    },
  ],
};

export default config;

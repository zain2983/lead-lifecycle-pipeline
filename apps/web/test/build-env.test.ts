import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Vercel builds the web app through `turbo run build`, and Turborepo's strict env mode hides from the build
// every variable turbo.json doesn't name. next.config.ts reads its variables at build time (the browser's
// Sentry DSN, the CSP hosts, the source-map upload), so a variable missing here is silently empty on Vercel
// even when it is set in the project: that is how SENTRY_DSN_WEB never reached production.
const root = path.resolve(import.meta.dirname, "../../..");
const nextConfig = readFileSync(path.join(root, "apps/web/next.config.ts"), "utf8");
const turbo = JSON.parse(readFileSync(path.join(root, "turbo.json"), "utf8")) as {
  globalPassThroughEnv?: string[];
  tasks: { build: { env?: string[]; passThroughEnv?: string[] } };
};

const allowed = [
  ...(turbo.tasks.build.env ?? []),
  ...(turbo.tasks.build.passThroughEnv ?? []),
  ...(turbo.globalPassThroughEnv ?? []),
];
const passes = (name: string) =>
  allowed.some((entry) =>
    entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name,
  );

// Set by Next itself, not by the environment.
const fromNext = new Set(["NODE_ENV", "NEXT_RUNTIME"]);

describe("the web build's environment (turbo.json)", () => {
  it("passes every variable next.config.ts reads", () => {
    const read = [
      ...new Set([...nextConfig.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1])),
    ]
      .filter((name): name is string => name !== undefined && !fromNext.has(name))
      .sort();
    expect(read).toContain("SENTRY_DSN_WEB");
    expect(read.filter((name) => !passes(name))).toEqual([]);
  });

  it("passes what the Sentry build plugin reads without naming it in the config", () => {
    // @sentry/nextjs reads the organization and project from the environment for the source-map upload.
    for (const name of ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"]) {
      expect(passes(name), name).toBe(true);
    }
  });

  it("keeps the upload token out of the cache key", () => {
    expect(turbo.tasks.build.env ?? []).not.toContain("SENTRY_AUTH_TOKEN");
  });
});

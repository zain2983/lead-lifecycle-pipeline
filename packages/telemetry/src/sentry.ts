/**
 * What every Sentry init in this repo shares (docs/adr/0023-sentry.md). Pure: no SDK is imported here, so the
 * browser, the server, the edge and the worker can all use it, and a test can check it without a DSN. It
 * imports nothing, so the browser bundle stays small; the scrubbing that needs `@repo/core` is in `sentry-scrub.ts`.
 */

/**
 * What the SDK may collect. Version 11 of the SDK has no `sendDefaultPii`; `dataCollection` replaced it, and
 * its defaults collect most things. This is every category off: no user fields or IP address, cookies,
 * headers, request or response bodies, URL query strings, database query data, queue job arguments or local
 * variables from stack frames. The error message, the stack, the route and the status stay.
 */
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [] as never[],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

export interface SentrySettings {
  dsn: string;
  environment: string;
  /** The commit this build or process came from, when the platform says (Vercel, GitHub Actions). */
  release: string | undefined;
  /** Share of new traces kept: 1 in development, 0.1 everywhere else. */
  traceRatio: number;
}

/** `development` unless Vercel or the process says otherwise. `SENTRY_ENVIRONMENT` wins. */
export function sentryEnvironment(env: Record<string, string | undefined>): string {
  const named = env.SENTRY_ENVIRONMENT?.trim() || env.VERCEL_ENV?.trim();
  if (named) return named;
  return env.NODE_ENV === "production" ? "production" : "development";
}

/** The one place the trace sample rate is decided: every trace in development, one in ten otherwise. */
export function traceRatioFor(environment: string): number {
  return environment === "development" ? 1 : 0.1;
}

/** Settings for one app, or `undefined` (the SDK stays off) while its DSN is unset. */
export function sentrySettings(
  dsn: string | undefined,
  env: Record<string, string | undefined>,
): SentrySettings | undefined {
  if (!dsn?.trim()) return undefined;
  const environment = sentryEnvironment(env);
  return {
    dsn: dsn.trim(),
    environment,
    release: env.VERCEL_GIT_COMMIT_SHA?.trim() || env.GITHUB_SHA?.trim() || undefined,
    traceRatio: traceRatioFor(environment),
  };
}

/**
 * Cron monitors exist only outside development: a monitor environment that stops checking in raises a
 * "missed" alert, and a laptop run is not a schedule.
 */
export function cronMonitorsEnabled(settings: SentrySettings | undefined): boolean {
  return settings !== undefined && settings.environment !== "development";
}

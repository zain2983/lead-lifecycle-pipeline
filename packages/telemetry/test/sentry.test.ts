import { describe, expect, it } from "vitest";
import {
  cronMonitorsEnabled,
  DATA_COLLECTION,
  sentryEnvironment,
  sentrySettings,
  traceRatioFor,
} from "../src/sentry.ts";
import { scrubEvent, scrubLog } from "../src/sentry-scrub.ts";

// Reserved example host: not a real DSN.
const DSN = "https://publickey@o0.ingest.example.com/1";

describe("settings", () => {
  it("is off without a DSN, blank or missing", () => {
    expect(sentrySettings(undefined, {})).toBeUndefined();
    expect(sentrySettings("", {})).toBeUndefined();
    expect(sentrySettings("   ", { NODE_ENV: "production" })).toBeUndefined();
  });

  it("traces every request in development and one in ten anywhere else", () => {
    expect(sentrySettings(DSN, {})?.traceRatio).toBe(1);
    expect(sentrySettings(DSN, { NODE_ENV: "development" })?.traceRatio).toBe(1);
    expect(sentrySettings(DSN, { NODE_ENV: "production" })?.traceRatio).toBe(0.1);
    expect(sentrySettings(DSN, { VERCEL_ENV: "preview" })?.traceRatio).toBe(0.1);
    expect(traceRatioFor("production")).toBe(0.1);
  });

  it("names the environment from SENTRY_ENVIRONMENT, then Vercel, then NODE_ENV", () => {
    expect(sentryEnvironment({ SENTRY_ENVIRONMENT: "staging", VERCEL_ENV: "production" })).toBe(
      "staging",
    );
    expect(sentryEnvironment({ VERCEL_ENV: "preview", NODE_ENV: "production" })).toBe("preview");
    expect(sentryEnvironment({ NODE_ENV: "production" })).toBe("production");
    expect(sentryEnvironment({ NODE_ENV: "test" })).toBe("development");
  });

  it("takes the release from Vercel's or Actions' commit", () => {
    expect(sentrySettings(DSN, { VERCEL_GIT_COMMIT_SHA: "abc123" })?.release).toBe("abc123");
    expect(sentrySettings(DSN, { GITHUB_SHA: "def456" })?.release).toBe("def456");
    expect(sentrySettings(DSN, {})?.release).toBeUndefined();
  });

  it("runs cron monitors only outside development", () => {
    expect(cronMonitorsEnabled(undefined)).toBe(false);
    expect(cronMonitorsEnabled(sentrySettings(DSN, {}))).toBe(false);
    expect(cronMonitorsEnabled(sentrySettings(DSN, { SENTRY_ENVIRONMENT: "production" }))).toBe(
      true,
    );
  });

  it("collects no user data, cookies, headers, bodies, queries or local variables", () => {
    expect(DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });
});

describe("scrubbing", () => {
  it("redacts personal data in the message, the exception and the breadcrumbs", () => {
    const event = scrubEvent({
      message: "failed for pat@example.com",
      exception: { values: [{ value: "call +1 201-555-0142 failed" }, {}] },
      breadcrumbs: [{ message: "gclid=Cj0KCQabc" }, {}],
    });
    expect(event.message).toBe("failed for [email]");
    expect(event.exception?.values?.[0]?.value).toBe("call [phone] failed");
    expect(JSON.stringify(event)).not.toContain("pat@example.com");
    expect(JSON.stringify(event)).not.toContain("555-0142");
  });

  it("leaves an event with nothing to scrub alone", () => {
    expect(scrubEvent({})).toEqual({});
    expect(scrubLog({ message: "ok" })).toEqual({ message: "ok" });
  });

  it("redacts a log message", () => {
    expect(scrubLog({ message: "mail pat@example.com" }).message).toBe("mail [email]");
  });
});

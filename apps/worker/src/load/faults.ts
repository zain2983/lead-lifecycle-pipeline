import { createRng } from "@repo/synthetic";
import type { Platform } from "./contracts.ts";

/** What the mock servers inject, as shares of requests (0 to 1). */
export interface FaultRates {
  /** 429 with `Retry-After`. */
  rateLimited: number;
  /** A 5xx in the platform's error shape. */
  serverError: number;
  /** No answer. Half of these are applied first, so the client can't know which happened. */
  timeout: number;
  /** A refusal no retry can fix (HubSpot 400, Meta code 100, Google INVALID_ARGUMENT). */
  badData: number;
  /** Google only: an accepted ingest that processing later ends as failed, partial or too recent. */
  processingProblem: number;
}

export const NO_FAULTS: FaultRates = {
  rateLimited: 0,
  serverError: 0,
  timeout: 0,
  badData: 0,
  processingProblem: 0,
};

/** The load test's default rates: chosen to exercise every error path, not measured from any platform. */
export const LOAD_FAULTS: FaultRates = {
  rateLimited: 0.01,
  serverError: 0.005,
  timeout: 0.0002,
  badData: 0.0003,
  processingProblem: 0.01,
};

export type Fault = "rate_limited" | "server_error" | "timeout" | "bad_data";

export interface Answer {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

export const RETRY_AFTER_SECONDS = 10;

/**
 * The documented error shapes (read for the classifiers, docs/evidence/phase-11): HubSpot's error object,
 * the Graph API error object and Google's `google.rpc.Status`. The texts are ours, and say so.
 */
export function errorAnswer(
  platform: Platform,
  fault: Exclude<Fault, "timeout">,
  detail = "injected by the mock server",
  retryAfterSeconds = RETRY_AFTER_SECONDS,
): Answer {
  const status = fault === "rate_limited" ? 429 : fault === "server_error" ? 503 : 400;
  const headers: Record<string, string> =
    fault === "rate_limited" ? { "retry-after": String(retryAfterSeconds) } : {};
  const message = `Mock ${fault}: ${detail}`;
  if (platform === "hubspot") {
    return {
      status,
      headers,
      body: {
        status: "error",
        message,
        correlationId: "00000000-mock-0000-0000-000000000000",
        ...(fault === "rate_limited"
          ? { errorType: "RATE_LIMIT", policyName: "TEN_SECONDLY_ROLLING" }
          : { category: fault === "bad_data" ? "VALIDATION_ERROR" : "INTERNAL_ERROR" }),
      },
    };
  }
  if (platform === "meta") {
    const code = fault === "rate_limited" ? 17 : fault === "server_error" ? 2 : 100;
    return {
      status,
      headers,
      body: {
        error: {
          message,
          type: "OAuthException",
          code,
          is_transient: fault !== "bad_data",
          fbtrace_id: "MOCK-trace",
        },
      },
    };
  }
  const rpc =
    fault === "rate_limited"
      ? "RESOURCE_EXHAUSTED"
      : fault === "server_error"
        ? "UNAVAILABLE"
        : "INVALID_ARGUMENT";
  return { status, headers, body: { error: { code: status, status: rpc, message } } };
}

/** A seeded draw per platform, so a run's faults repeat as far as request order does. */
export function createFaultPlan(seed: number, initial: FaultRates = NO_FAULTS) {
  let rates = initial;
  const root = createRng(seed, "mock-faults");
  const rng = {
    hubspot: root.fork("hubspot"),
    meta: root.fork("meta"),
    google: root.fork("google"),
  };
  return {
    set(next: FaultRates) {
      rates = next;
    },
    draw(platform: Platform): Fault | null {
      let roll = rng[platform].next();
      for (const [fault, rate] of [
        ["rate_limited", rates.rateLimited],
        ["server_error", rates.serverError],
        ["timeout", rates.timeout],
        ["bad_data", rates.badData],
      ] as const) {
        if (roll < rate) return fault;
        roll -= rate;
      }
      return null;
    },
    /** True: apply the request before dropping its answer. */
    applyBeforeTimeout: (platform: Platform) => rng[platform].chance(0.5),
    processingProblem(): "FAILED" | "PARTIAL_SUCCESS" | "TOO_RECENT_CLICK" | null {
      if (!rng.google.chance(rates.processingProblem)) return null;
      return rng.google.pick(["FAILED", "PARTIAL_SUCCESS", "TOO_RECENT_CLICK"] as const);
    },
  };
}

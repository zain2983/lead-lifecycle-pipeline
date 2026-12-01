import type { ErrorClass } from "@repo/core";
import { HubSpotApiError, HubSpotOutcomeUnknownError } from "./api.ts";
import { HubSpotContractError } from "./contact-read.ts";
import { HubSpotRateLimitedError } from "./limiter.ts";
import { HubSpotOAuthError } from "./oauth.ts";
import { HubSpotNotInstalledError } from "./token-manager.ts";

/**
 * HubSpot failures to error classes (PLAN Phase 11.2). Pages read 2026-11-30.
 *
 * - Status codes and the error body (`status`, `message`, `category`, `errors`, `correlationId`; every
 *   field optional): 401, 403, 414, 423 ("wait at least 2 seconds"), 429, 477 (data migration, with a
 *   `Retry-After` of up to 24 h), 502/503/504/521/523/524 ("pause, then retry"), 525/526 (SSL)
 *   https://developers.hubspot.com/docs/api-reference/error-handling
 * - A 429's `policyName`: `TEN_SECONDLY_ROLLING` or `DAILY`
 *   https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines
 */
export function classifyHubSpotResponse(status: number, body: string): ErrorClass {
  let parsed: { category?: unknown; policyName?: unknown } = {};
  try {
    parsed = (JSON.parse(body) as typeof parsed) ?? {};
  } catch {
    // Not JSON: the status decides.
  }
  if (status === 429) return parsed.policyName === "DAILY" ? "retry_later" : "rate_limited";
  if (status === 477) return "retry_later";
  if (status === 401) return "auth";
  if (status === 403) return "config";
  // UNVERIFIED: the error-handling page names no conflict status; contact APIs answer 409 for a duplicate.
  if (status === 409) return "duplicate";
  if (status === 423) return "transient";
  if (status === 522 || status === 525 || status === 526) return "config";
  if (status >= 500) return "transient";
  if (status === 400 || status === 404 || status === 414) return "bad_data";
  if (parsed.category === "VALIDATION_ERROR") return "bad_data";
  return "unclassified";
}

/** The class of anything a HubSpot call can throw, or null when it isn't a HubSpot failure. */
export function classifyHubSpotError(error: unknown): ErrorClass | null {
  if (error instanceof HubSpotApiError) return classifyHubSpotResponse(error.status, error.body);
  if (error instanceof HubSpotOutcomeUnknownError) return "transient";
  if (error instanceof HubSpotRateLimitedError) return "rate_limited";
  if (error instanceof HubSpotNotInstalledError) return "config";
  if (error instanceof HubSpotContractError) return "unclassified";
  if (error instanceof HubSpotOAuthError) {
    const status = error.status;
    if (error.kind === "invalid_response") return "unclassified";
    if (status === undefined || status >= 500) return "transient";
    return status === 429 ? "rate_limited" : "auth";
  }
  return null;
}

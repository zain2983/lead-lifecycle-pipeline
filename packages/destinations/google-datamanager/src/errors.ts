import type { ErrorClass } from "@repo/core";

/**
 * Data Manager API errors to error classes (PLAN Phase 11.2). Pages read 2026-11-30.
 *
 * Request errors follow Google's error model: `error.status` is the canonical code, `error.code` the HTTP
 * status, with `ErrorInfo.reason`, `ErrorInfo.metadata.quota_limit` and `BadRequest.fieldViolations` in
 * `error.details`. The same page says to retry only server errors and per-minute rate limits, and to wait
 * for the daily reset on a per-day limit.
 * https://developers.google.com/data-manager/api/devguides/concepts/understand-errors
 */
interface GoogleError {
  status?: unknown;
  details?: {
    "@type"?: string;
    reason?: string;
    metadata?: { quota_limit?: string };
    fieldViolations?: { field?: string }[];
  }[];
}

export function classifyGoogleError(httpStatus: number, body?: unknown): ErrorClass {
  const error = (body as { error?: GoogleError } | null | undefined)?.error;
  const status = typeof error?.status === "string" ? error.status : null;
  const details = Array.isArray(error?.details) ? error.details : [];
  if (status === "RESOURCE_EXHAUSTED" || httpStatus === 429) {
    const daily = details.some((d) => d.metadata?.quota_limit?.includes("PerDay"));
    return daily ? "retry_later" : "rate_limited";
  }
  if (status === "UNAUTHENTICATED" || httpStatus === 401) return "auth";
  if (status === "ALREADY_EXISTS") return "duplicate";
  if (status === "ABORTED") return "transient";
  if (["PERMISSION_DENIED", "NOT_FOUND", "FAILED_PRECONDITION"].includes(status ?? "")) {
    return "config";
  }
  if (httpStatus === 403 || httpStatus === 404) return "config";
  if (status === "INVALID_ARGUMENT" || httpStatus === 400) {
    // A bad account or conversion action ID is our setup, not the event's data.
    const fields = details.flatMap((d) => d.fieldViolations ?? []).map((v) => v.field ?? "");
    const destinationOnly = fields.length > 0 && fields.every((f) => f.startsWith("destinations"));
    return destinationOnly ? "config" : "bad_data";
  }
  if (["UNAVAILABLE", "INTERNAL", "DEADLINE_EXCEEDED", "UNKNOWN"].includes(status ?? "")) {
    return "transient";
  }
  if (httpStatus >= 500) return "transient";
  return "unclassified";
}

/**
 * `ProcessingErrorReason` values of `requestStatus:retrieve` (what happened to an accepted request).
 * https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve
 */
const PROCESSING: Record<string, ErrorClass> = {
  DUPLICATE_GCLID: "duplicate",
  DUPLICATE_TRANSACTION_ID: "duplicate",
  INTERNAL_ERROR: "transient",
  TOO_RECENT_CLICK: "retry_later",
  TOO_RECENT_CALL: "retry_later",
  DESTINATION_TOO_RECENTLY_CREATED: "retry_later",
  DESTINATION_ACCOUNT_ENHANCED_CONVERSIONS_TERMS_NOT_SIGNED: "config",
  NO_CONSENT: "config",
  CUSTOM_VARIABLE_NOT_ENABLED: "config",
  EXTERNAL_ATTRIBUTION_DATA_MISSING: "config",
  INVALID_OPERATING_ACCOUNT_FOR_CLICK: "config",
  ONE_PER_CLICK_CONVERSION_ACTION_NOT_PERMITTED_WITH_BRAID: "config",
  CLICK_NOT_FOUND: "bad_data",
  CONVERSION_PRECEDES_CLICK: "bad_data",
  DENIED_CONSENT: "bad_data",
  UNKNOWN_CONSENT: "bad_data",
  EVENT_TOO_OLD: "bad_data",
  EXPIRED_CLICK: "bad_data",
  EXPIRED_CALL: "bad_data",
  INVALID_CALL: "bad_data",
  INVALID_CLICK: "bad_data",
  INVALID_EVENT: "bad_data",
  INVALID_FORMAT: "bad_data",
  INVALID_AD_IDENTIFIERS: "bad_data",
  INVALID_GCLID: "bad_data",
  INVALID_GBRAID: "bad_data",
  INVALID_WBRAID: "bad_data",
};

export function classifyGoogleProcessingReason(reason: string): ErrorClass {
  return PROCESSING[reason.replace(/^PROCESSING_ERROR_REASON_/, "")] ?? "unclassified";
}

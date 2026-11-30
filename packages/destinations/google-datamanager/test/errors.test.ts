import { describe, expect, it } from "vitest";
import { classifyGoogleError, classifyGoogleProcessingReason } from "../src/errors.ts";

// Error bodies as shown on
// https://developers.google.com/data-manager/api/devguides/concepts/understand-errors
const body = (status: string, details: object[] = []) => ({
  error: { status, message: "x", details },
});
const quota = (limit: string) => ({
  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
  reason: "RATE_LIMIT_EXCEEDED",
  metadata: { quota_limit: limit },
});
const violation = (field: string) => ({
  "@type": "type.googleapis.com/google.rpc.BadRequest",
  fieldViolations: [{ field, reason: "INVALID_NUMBER_FORMAT" }],
});

describe("classifyGoogleError", () => {
  it.each([
    [400, body("INVALID_ARGUMENT", [violation("events.events[0].transaction_id")]), "bad_data"],
    [
      400,
      body("INVALID_ARGUMENT", [violation("destinations[0].login_account.account_id")]),
      "config",
    ],
    [401, body("UNAUTHENTICATED"), "auth"],
    [403, body("PERMISSION_DENIED"), "config"],
    [404, body("NOT_FOUND"), "config"],
    [400, body("FAILED_PRECONDITION"), "config"],
    [409, body("ABORTED"), "transient"],
    [409, body("ALREADY_EXISTS"), "duplicate"],
    [
      429,
      body("RESOURCE_EXHAUSTED", [quota("IngestionMutateRequestsPerMinutePerProject")]),
      "rate_limited",
    ],
    [
      429,
      body("RESOURCE_EXHAUSTED", [quota("IngestionMutateRequestsPerDayPerProject")]),
      "retry_later",
    ],
    [500, body("INTERNAL"), "transient"],
    [503, "unavailable", "transient"],
    [504, body("DEADLINE_EXCEEDED"), "transient"],
    [418, "teapot", "unclassified"],
  ] as const)("HTTP %s %o is %s", (status, answer, expected) => {
    expect(classifyGoogleError(status, answer)).toBe(expected);
  });

  // https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve
  it.each([
    ["DUPLICATE_TRANSACTION_ID", "duplicate"],
    ["INTERNAL_ERROR", "transient"],
    ["TOO_RECENT_CLICK", "retry_later"],
    ["DESTINATION_TOO_RECENTLY_CREATED", "retry_later"],
    ["NO_CONSENT", "config"],
    ["INVALID_GCLID", "bad_data"],
    ["DECRYPTION_ERROR", "unclassified"],
  ])("processing reason %s is %s", (reason, expected) => {
    expect(classifyGoogleProcessingReason(`PROCESSING_ERROR_REASON_${reason}`)).toBe(expected);
  });
});

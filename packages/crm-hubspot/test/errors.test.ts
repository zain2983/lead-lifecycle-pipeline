import { describe, expect, it } from "vitest";
import { HubSpotApiError, HubSpotOutcomeUnknownError } from "../src/api.ts";
import { classifyHubSpotError } from "../src/errors.ts";
import { HubSpotOAuthError } from "../src/oauth.ts";
import { HubSpotNotInstalledError } from "../src/token-manager.ts";

// Body shapes from https://developers.hubspot.com/docs/api-reference/error-handling and, for the 429
// policy names, https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines.
const api = (status: number, body: object | string = {}) =>
  new HubSpotApiError(
    "GET",
    "/crm/objects/2026-09/contacts/1",
    status,
    typeof body === "string" ? body : JSON.stringify(body),
  );

describe("classifyHubSpotError", () => {
  it.each([
    [400, { status: "error", category: "VALIDATION_ERROR" }, "bad_data"],
    [401, { status: "error" }, "auth"],
    [403, { status: "error" }, "config"],
    [409, { status: "error", category: "CONFLICT" }, "duplicate"],
    [414, {}, "bad_data"],
    [423, {}, "transient"],
    [429, { policyName: "TEN_SECONDLY_ROLLING" }, "rate_limited"],
    [429, { policyName: "DAILY" }, "retry_later"],
    [477, {}, "retry_later"],
    [502, "<html>timeout</html>", "transient"],
    [503, {}, "transient"],
    [524, {}, "transient"],
    [525, {}, "config"],
    [418, {}, "unclassified"],
  ] as const)("HTTP %s %o is %s", (status, body, expected) => {
    expect(classifyHubSpotError(api(status, body))).toBe(expected);
  });

  it("reads the client's other failures", () => {
    expect(classifyHubSpotError(new HubSpotOutcomeUnknownError("POST", "/x", "no response"))).toBe(
      "transient",
    );
    expect(classifyHubSpotError(new HubSpotNotInstalledError(1n))).toBe("config");
    expect(classifyHubSpotError(new HubSpotOAuthError("x", "rejected", 400))).toBe("auth");
    expect(classifyHubSpotError(new HubSpotOAuthError("x", "unknown"))).toBe("transient");
    expect(classifyHubSpotError(new HubSpotOAuthError("x", "invalid_response", 200))).toBe(
      "unclassified",
    );
    expect(classifyHubSpotError(new Error("database"))).toBeNull();
  });
});

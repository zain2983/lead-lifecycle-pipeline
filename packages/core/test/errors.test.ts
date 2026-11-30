import { describe, expect, it } from "vitest";
import { ERROR_CLASSES, isRetryable, RETRY_POLICY } from "../src/errors.ts";

describe("error classes", () => {
  it("retries only rate_limited and transient now, retry_later much later, nothing else", () => {
    expect(ERROR_CLASSES.filter(isRetryable)).toEqual(["rate_limited", "transient", "retry_later"]);
    expect(RETRY_POLICY.retry_later).toBe("later");
    expect(Object.keys(RETRY_POLICY).sort()).toEqual([...ERROR_CLASSES].sort());
  });
});

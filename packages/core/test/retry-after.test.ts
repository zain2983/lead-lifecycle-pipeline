import { describe, expect, it } from "vitest";
import { MAX_RETRY_AFTER_MS, retryAfterMs } from "../src/retry-after.ts";

const now = Date.parse("2026-12-01T10:00:00Z");

describe("retryAfterMs", () => {
  it("reads whole seconds and HTTP dates", () => {
    expect(retryAfterMs("10", now)).toBe(10_000);
    expect(retryAfterMs(" 120 ", now)).toBe(120_000);
    expect(retryAfterMs("Tue, 01 Dec 2026 10:02:00 GMT", now)).toBe(120_000);
  });

  it("ignores what asks for no wait or can't be read", () => {
    for (const value of [null, undefined, "", "0", "-5", "1.5", "soon", "later please"]) {
      expect(retryAfterMs(value, now), String(value)).toBeUndefined();
    }
    expect(retryAfterMs("Tue, 01 Dec 2026 09:00:00 GMT", now)).toBeUndefined();
  });

  it("cuts a wait longer than a day", () => {
    expect(retryAfterMs("999999999", now)).toBe(MAX_RETRY_AFTER_MS);
  });
});

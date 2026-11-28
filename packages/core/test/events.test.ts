import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONVERSION_ACTIONS, type ConversionActionName, conversionEventId } from "../src/events.ts";

const leadId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const browserEventId = "11111111-2222-4333-8444-555555555555";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("conversionEventId", () => {
  it("is sha256(lead_id|action) for a once-per-lead action", () => {
    expect(conversionEventId({ leadId, action: "sql_accepted" })).toBe(
      sha(`${leadId}|sql_accepted`),
    );
    // Pinned: changing the format would re-identify every event already sent.
    expect(conversionEventId({ leadId, action: "sql_accepted" })).toBe(
      "63d2e2c0250f1c04b19303d2fd19675a1eadc214f29c3c346e475d5fb1e18c8d",
    );
    expect(conversionEventId({ leadId, action: "mql", occurrenceKey: "" })).toBe(
      sha(`${leadId}|mql`),
    );
  });

  it("adds the occurrence key for a repeatable action", () => {
    const first = conversionEventId({ leadId, action: "showed", occurrenceKey: "deal-1" });
    expect(first).toBe(sha(`${leadId}|showed|deal-1`));
    expect(conversionEventId({ leadId, action: "showed", occurrenceKey: "deal-2" })).not.toBe(
      first,
    );
    expect(conversionEventId({ leadId, action: "closed_won", occurrenceKey: "deal-1" })).not.toBe(
      first,
    );
  });

  it("requires the key exactly where an action repeats", () => {
    for (const [name, spec] of Object.entries(CONVERSION_ACTIONS)) {
      const action = name as ConversionActionName;
      const withKey = () => conversionEventId({ leadId, action, occurrenceKey: "k" });
      const without = () => conversionEventId({ leadId, action });
      expect(spec.repeatable ? without : withKey, action).toThrow(TypeError);
      expect(spec.repeatable ? withKey : without, action).not.toThrow();
    }
    for (const occurrenceKey of ["", " deal-1", "deal-1 "]) {
      expect(() => conversionEventId({ leadId, action: "showed", occurrenceKey })).toThrow();
    }
  });

  it("reuses the browser event ID for the website lead, unchanged", () => {
    expect(conversionEventId({ leadId, action: "lead", browserEventId })).toBe(browserEventId);
    expect(conversionEventId({ leadId, action: "lead" })).toBe(sha(`${leadId}|lead`));
    expect(() => conversionEventId({ leadId, action: "mql", browserEventId })).toThrow();
    expect(() =>
      conversionEventId({ leadId, action: "lead", browserEventId: "not-a-uuid" }),
    ).toThrow();
  });

  it("refuses what it would have to change or guess", () => {
    expect(() => conversionEventId({ leadId: leadId.toUpperCase(), action: "mql" })).toThrow();
    expect(() => conversionEventId({ leadId: "", action: "mql" })).toThrow();
    expect(() =>
      conversionEventId({ leadId, action: "toString" as ConversionActionName }),
    ).toThrow();
    expect(() =>
      conversionEventId({
        leadId,
        action: "lead",
        browserEventId: "ABCDEF12-2222-4333-8444-555555555555",
      }),
    ).toThrow();
  });
});

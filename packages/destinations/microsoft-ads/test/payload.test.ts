import { describe, expect, it } from "vitest";
import {
  buildAdjustmentRequest,
  buildApplyRequest,
  type MicrosoftConversion,
  redactMicrosoftRequest,
  sendRuleProblems,
} from "../src/index.ts";

const now = new Date("2026-11-20T12:00:00Z");
const conversion: MicrosoftConversion = {
  action: "sql_accepted",
  sensitive: false,
  eventTime: new Date("2026-11-19T15:30:00Z"),
  value: 520,
  msclkid: "synthetic-msclkid-AbC123",
};

/** Words no payload of a sensitive site may hold. */
const HEALTH = /rehab|admit|verif|qualified|health|patient|treatment|clinic|showed|closed|mql|sql/i;

describe("golden payloads", () => {
  it("an offline conversion", () => {
    expect(buildApplyRequest(conversion, now)).toEqual({
      ok: true,
      request: {
        OfflineConversions: [
          {
            MicrosoftClickId: "synthetic-msclkid-AbC123",
            ConversionName: "synthetic_sql_accepted",
            ConversionTime: "2026-11-19T15:30:00.000Z",
            ConversionValue: 520,
            ConversionCurrencyCode: "USD",
          },
        ],
      },
    });
  });

  it("a sensitive site: click ID, a neutral name, the table value, and no health word", () => {
    const built = buildApplyRequest(
      { ...conversion, action: "admit", sensitive: true, value: 400 },
      now,
    );
    expect(built).toEqual({
      ok: true,
      request: {
        OfflineConversions: [
          {
            MicrosoftClickId: "synthetic-msclkid-AbC123",
            ConversionName: "synthetic_stage_5",
            ConversionTime: "2026-11-19T15:30:00.000Z",
            ConversionValue: 400,
            ConversionCurrencyCode: "USD",
          },
        ],
      },
    });
    expect(JSON.stringify(built)).not.toMatch(HEALTH);
  });

  it("a retraction and a restatement name the original click, goal and time", () => {
    const base = { ...conversion, adjustmentTime: new Date("2026-11-20T09:00:00Z") };
    const original = {
      MicrosoftClickId: "synthetic-msclkid-AbC123",
      ConversionName: "synthetic_sql_accepted",
      ConversionTime: "2026-11-19T15:30:00.000Z",
      AdjustmentTime: "2026-11-20T09:00:00.000Z",
    };
    expect(buildAdjustmentRequest({ ...base, type: "retract" }, now)).toEqual({
      ok: true,
      request: { OfflineConversionAdjustments: [{ AdjustmentType: "Retract", ...original }] },
    });
    expect(buildAdjustmentRequest({ ...base, type: "restate", total: 120.5 }, now)).toEqual({
      ok: true,
      request: {
        OfflineConversionAdjustments: [
          {
            AdjustmentType: "Restate",
            ...original,
            AdjustmentValue: 120.5,
            AdjustmentCurrencyCode: "USD",
          },
        ],
      },
    });
  });

  it("no value sends none", () => {
    const built = buildApplyRequest({ ...conversion, value: null }, now);
    expect(built.ok && Object.keys(built.request.OfflineConversions[0] ?? {})).toEqual([
      "MicrosoftClickId",
      "ConversionName",
      "ConversionTime",
    ]);
  });
});

describe("what is refused here", () => {
  it("a missing click ID, a bad value, a future or too old time", () => {
    const refused = (over: Partial<MicrosoftConversion>) =>
      buildApplyRequest({ ...conversion, ...over }, now);
    expect(refused({ msclkid: undefined }).ok).toBe(false);
    expect(refused({ value: -1 }).ok).toBe(false);
    expect(refused({ eventTime: new Date("2026-11-21T00:00:00Z") }).ok).toBe(false);
    expect(refused({ eventTime: new Date("2026-08-01T00:00:00Z") }).ok).toBe(false);
    expect(refused({ eventTime: new Date("nonsense") }).ok).toBe(false);
  });

  it("an adjustment dated before its conversion", () => {
    expect(
      buildAdjustmentRequest(
        { ...conversion, type: "retract", adjustmentTime: new Date("2026-11-19T00:00:00Z") },
        now,
      ),
    ).toEqual({ ok: false, problems: ["AdjustmentTime is before the conversion"] });
  });

  it("a click ID that isn't labelled synthetic is never sent", () => {
    const built = buildApplyRequest({ ...conversion, msclkid: "0123456789abcdef" }, now);
    if (!built.ok) throw new Error("should build");
    expect(sendRuleProblems(built.request)).toHaveLength(1);
  });

  it("the stored request holds no click ID", () => {
    const built = buildApplyRequest(conversion, now);
    if (!built.ok) throw new Error("should build");
    expect(JSON.stringify(redactMicrosoftRequest(built.request))).not.toContain("AbC123");
  });
});

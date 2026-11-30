import { describe, expect, it } from "vitest";
import { buildIngestRequest, type GoogleConversion, ingestRuleProblems } from "../src/payload.ts";
import { redactIngestRequest, scrubGoogleResponse } from "../src/redact.ts";

const destination = {
  loginAccountId: "1111111111",
  operatingAccountId: "2222222222",
  conversionActionId: "333",
};
const now = new Date("2026-11-20T12:00:00Z");
const conversion = (over: Partial<GoogleConversion> = {}): GoogleConversion => ({
  eventId: "e".repeat(64),
  // 15:30 at +05:00 is the same instant, written in UTC.
  eventTime: new Date("2026-11-20T15:30:00+05:00"),
  value: 520,
  clickIds: { gclid: "synthetic-gclid-abc", wbraid: "ignored" },
  consent: { adUserData: "granted", adPersonalization: "denied" },
  ...over,
});
const build = (list: GoogleConversion[], validateOnly = false) =>
  buildIngestRequest(destination, list, { validateOnly, now });

describe("events:ingest", () => {
  it("golden request: accounts, one click ID, event-level consent, no userData", () => {
    expect(build([conversion()])).toEqual({
      ok: true,
      request: {
        destinations: [
          {
            operatingAccount: { accountType: "GOOGLE_ADS", accountId: "2222222222" },
            loginAccount: { accountType: "GOOGLE_ADS", accountId: "1111111111" },
            productDestinationId: "333",
          },
        ],
        events: [
          {
            transactionId: "e".repeat(64),
            eventTimestamp: "2026-11-20T10:30:00.000Z",
            eventSource: "WEB",
            adIdentifiers: { gclid: "synthetic-gclid-abc" },
            conversionValue: 520,
            currency: "USD",
            consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_DENIED" },
          },
        ],
        validateOnly: false,
      },
    });
  });

  it("falls back to gbraid then wbraid, and leaves out a missing value", () => {
    const result = build([conversion({ value: null, clickIds: { gbraid: "G", wbraid: "W" } })]);
    expect(result.ok && result.request.events[0]).toMatchObject({
      adIdentifiers: { gbraid: "G" },
    });
    expect(result.ok && result.request.events[0]).not.toHaveProperty("conversionValue");
    expect(result.ok && result.request.events[0]).not.toHaveProperty("currency");
  });

  it("fails the whole batch for one bad event, and lists every problem", () => {
    const result = build([
      conversion(),
      conversion({ eventId: "b", clickIds: {} }),
      conversion({ eventId: "c", eventTime: new Date("2026-11-21T00:00:00Z"), value: -1 }),
      conversion(),
    ]);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.problems.map((p) => [p.index, p.problem])).toEqual([
      [1, "one of gclid, gbraid or wbraid is required"],
      [2, "eventTimestamp is in the future"],
      [2, "conversionValue must be a non-negative number"],
      [3, "transactionId appears twice in the batch"],
    ]);
    expect(
      buildIngestRequest({ ...destination, operatingAccountId: "222-222-2222" }, [conversion()], {
        validateOnly: true,
        now,
      }).ok,
    ).toBe(false);
  });

  it("enforces the ingest rule: labelled synthetic gclids only, no userData", () => {
    expect(ingestRuleProblems([conversion()])).toEqual([]);
    expect(
      ingestRuleProblems([
        conversion({ clickIds: { gclid: "Cj0KCQ-real-looking" } }),
        conversion({ clickIds: { wbraid: "synthetic-gclid-x" } }),
        { ...conversion(), userData: {} } as GoogleConversion,
      ]).map((p) => p.index),
    ).toEqual([0, 1, 2]);
  });

  it("masks IDs an answer echoes, without eating unrelated text", () => {
    const result = build([conversion()]);
    expect(
      result.ok &&
        scrubGoogleResponse(
          { message: "gclid synthetic-gclid-abc, account 2222222222, request 333-1" },
          result.request,
        ),
    ).toEqual({ message: "gclid <redacted>, account <redacted>, request 333-1" });
  });

  it("masks account and click IDs for the ledger", () => {
    const result = build([conversion()]);
    const redacted = JSON.stringify(result.ok && redactIngestRequest(result.request));
    expect(redacted).not.toMatch(/1111111111|2222222222|synthetic-gclid-abc|"333"/);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildTikTokEvent,
  redactTikTokRequest,
  sendRuleProblems,
  type TikTokConversion,
} from "../src/index.ts";

const EMAIL = "a".repeat(64);
const PHONE = "b".repeat(64);
const lead: TikTokConversion = {
  eventId: "0f0e0d0c-0b0a-4908-8706-050403020100",
  action: "lead",
  sensitive: false,
  websiteEvent: true,
  eventTime: new Date("2026-11-19T15:30:00.900Z"),
  value: 104,
  pageUrl: "https://saas.example.com/demo?ttclid=synthetic-ttclid-1&q=x#form",
  user: {
    ttclid: "synthetic-ttclid-AbC",
    emailSha256: [EMAIL],
    phoneSha256: [PHONE],
    userAgent: "Mozilla/5.0 (synthetic visitor)",
  },
};

describe("golden payloads", () => {
  it("the website lead", () => {
    expect(buildTikTokEvent(lead)).toEqual({
      ok: true,
      event: {
        event: "Lead",
        event_time: 1_795_102_200,
        event_id: "0f0e0d0c-0b0a-4908-8706-050403020100",
        user: {
          ttclid: "synthetic-ttclid-AbC",
          email: [EMAIL],
          phone: [PHONE],
          user_agent: "Mozilla/5.0 (synthetic visitor)",
        },
        page: { url: "https://saas.example.com/demo" },
        properties: { value: 104, currency: "USD" },
      },
    });
  });

  it("the click ID alone is enough, and no value sends none", () => {
    const built = buildTikTokEvent({
      ...lead,
      value: null,
      user: { ttclid: "synthetic-ttclid-AbC" },
    });
    expect(built).toEqual({
      ok: true,
      event: {
        event: "Lead",
        event_time: 1_795_102_200,
        event_id: lead.eventId,
        user: { ttclid: "synthetic-ttclid-AbC" },
        page: { url: "https://saas.example.com/demo" },
      },
    });
  });
});

describe("what is never built", () => {
  const problems = (over: Partial<TikTokConversion>) => {
    const built = buildTikTokEvent({ ...lead, ...over });
    return built.ok ? [] : built.problems;
  };

  it("anything of a sensitive site, and no word of it in the refusal", () => {
    const built = buildTikTokEvent({
      ...lead,
      sensitive: true,
      pageUrl: "https://rehab.example.com/admissions",
    });
    expect(built).toEqual({ ok: false, problems: ["a sensitive site sends TikTok nothing"] });
  });

  it("a CRM stage", () => {
    for (const over of [{ websiteEvent: false }, { action: "sql_accepted" as const }]) {
      expect(problems(over)).toEqual(["only the website lead can be sent to TikTok"]);
    }
  });

  it("without ttclid, event_id or a page, or with a plain email", () => {
    expect(problems({ user: { ttclid: null } })).not.toEqual([]);
    expect(problems({ eventId: "" })).not.toEqual([]);
    expect(problems({ pageUrl: null })).not.toEqual([]);
    const plain = problems({
      user: { ttclid: "synthetic-ttclid-1", emailSha256: ["someone@example.com"] },
    });
    expect(plain.join()).toContain("SHA-256");
    expect(plain.join()).not.toContain("someone");
  });

  it("a click ID that isn't labelled synthetic is never sent", () => {
    const built = buildTikTokEvent({ ...lead, user: { ttclid: "E.C.P.real" } });
    if (!built.ok) throw new Error("should build");
    expect(sendRuleProblems([built.event])).toHaveLength(1);
  });

  it("the stored request holds no user value or code", () => {
    const built = buildTikTokEvent(lead);
    if (!built.ok) throw new Error("should build");
    const stored = JSON.stringify(
      redactTikTokRequest({
        event_source: "web",
        event_source_id: "PIXELCODE123",
        test_event_code: "TEST999",
        data: [built.event],
      }),
    );
    for (const value of [EMAIL, PHONE, "AbC", "Mozilla", "PIXELCODE123", "TEST999"]) {
      expect(stored).not.toContain(value);
    }
  });
});

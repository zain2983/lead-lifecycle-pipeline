import { describe, expect, it } from "vitest";
import { buildMetaEvent, type MetaConversion } from "../src/payload.ts";

// Golden payloads: the exact server event for each case, from synthetic inputs. EM is the SHA-256 of
// jane.doe@example.com; PH is a placeholder.
const EM = "86e0b9e56c17cc4d12387e1949b85053fbe73bc3ce5a1188713a9d300cc6133d";
const PH = "a".repeat(64);
const eventTime = new Date("2026-11-20T10:30:00.900Z");
const fbc = "fb.1.1795170000000.synthetic-fbclid-AbC";
const user = {
  emailSha256: [EM],
  phoneSha256: [PH],
  fbc,
  fbp: "fb.1.1795170000000.1098115397",
};

const base: MetaConversion = {
  eventId: "e".repeat(64),
  action: "sql_accepted",
  sensitive: false,
  websiteEvent: false,
  eventTime,
  value: 520,
  limitedDataUse: false,
  user,
};

const built = (over: Partial<MetaConversion>) => {
  const result = buildMetaEvent({ ...base, ...over });
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.event;
};
const problems = (over: Partial<MetaConversion>) => {
  const result = buildMetaEvent({ ...base, ...over });
  return result.ok ? [] : result.problems;
};

describe("Meta golden payloads", () => {
  it("website Lead, paired with the Pixel by event_id + event_name", () => {
    const browserEventId = "0f0e0d0c-0b0a-4908-8706-050403020100";
    expect(
      built({
        eventId: browserEventId,
        action: "lead",
        websiteEvent: true,
        value: 104,
        eventSourceUrl: "https://quillmark.example.com/demo",
        user: { ...user, clientUserAgent: "synthetic-agent/1.0" },
      }),
    ).toEqual({
      event_name: "Lead",
      event_time: 1795170600,
      event_id: browserEventId,
      action_source: "website",
      event_source_url: "https://quillmark.example.com/demo",
      user_data: {
        fbc,
        em: [EM],
        ph: [PH],
        fbp: user.fbp,
        client_user_agent: "synthetic-agent/1.0",
      },
      custom_data: { value: 104, currency: "USD" },
    });
  });

  it("a CRM stage is system_generated, without the Conversion Leads fields", () => {
    expect(built({})).toEqual({
      event_name: "sql_accepted",
      event_time: 1795170600,
      event_id: "e".repeat(64),
      action_source: "system_generated",
      user_data: { fbc, em: [EM], ph: [PH], fbp: user.fbp },
      custom_data: { value: 520, currency: "USD" },
    });
  });

  it("a sensitive site sends fbc alone and a neutral name, whatever it is given", () => {
    const event = built({
      sensitive: true,
      action: "admit",
      value: 400,
      eventSourceUrl: "https://harborlight.example.com/admissions",
      user: { ...user, clientUserAgent: "synthetic-agent/1.0", clientIpAddress: "192.0.2.1" },
    });
    expect(event).toEqual({
      event_name: "stage_5",
      event_time: 1795170600,
      event_id: "e".repeat(64),
      action_source: "system_generated",
      user_data: { fbc },
      custom_data: { value: 400, currency: "USD" },
    });
    expect(JSON.stringify(event)).not.toMatch(/admit|admission|recovery|harborlight|verified/i);
  });

  it("makes fbc from fbclid without changing its case", () => {
    expect(
      built({
        user: { fbclid: "AbCdEf", fbclidSeenAt: new Date(1795170000000) },
      }).user_data,
    ).toEqual({ fbc: "fb.1.1795170000000.AbCdEf" });
  });

  it("sends Limited Data Use only with a client IP address", () => {
    expect(
      built({ limitedDataUse: true, user: { ...user, clientIpAddress: "192.0.2.1" } }),
    ).toMatchObject({
      data_processing_options: ["LDU"],
      data_processing_options_country: 0,
      data_processing_options_state: 0,
      user_data: { client_ip_address: "192.0.2.1" },
    });
    expect(problems({ limitedDataUse: true })).toEqual([
      "Limited Data Use without a client IP address is not sent",
    ]);
  });

  it("leaves custom_data out when there is no value", () => {
    expect(built({ value: null })).not.toHaveProperty("custom_data");
  });

  it("refuses what must not be sent", () => {
    expect(problems({ user: { emailSha256: ["jane.doe@example.com"], fbc } })[0]).toContain(
      "never sent in plain text",
    );
    expect(problems({ sensitive: true, action: "lead", websiteEvent: true })).toContain(
      "a sensitive site sends no website event",
    );
    expect(problems({ sensitive: true, user: { emailSha256: [EM] } })).toEqual([
      "a sensitive site's event needs fbc",
    ]);
    expect(problems({ action: "lead", websiteEvent: true })).toEqual([
      "a website event needs client_user_agent",
      "a website event needs event_source_url",
    ]);
    expect(problems({ user: {} })).toEqual(["user_data is empty"]);
  });
});

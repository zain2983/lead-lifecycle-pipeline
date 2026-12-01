import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMetaClient } from "../src/client.ts";
import type { MetaServerEvent } from "../src/payload.ts";
import { redactMetaRequest, scrubMetaResponse } from "../src/redact.ts";
import { startFakeMeta } from "../src/testing/fake-meta.ts";

// The client against the in-process fake (not Meta).
const config = { datasetId: "100000000000001", accessToken: "fake-token", testEventCode: "TEST1" };
let fake: Awaited<ReturnType<typeof startFakeMeta>>;
beforeEach(async () => {
  fake = await startFakeMeta(config);
});
afterEach(() => fake.close());

const client = (over = {}) => createMetaClient({ ...config, baseUrl: fake.url, ...over });
const event = (over: Partial<MetaServerEvent> = {}): MetaServerEvent => ({
  event_name: "mql",
  event_time: Math.floor(Date.now() / 1000) - 60,
  event_id: "e1",
  action_source: "system_generated",
  user_data: { fbc: "fb.1.1.synthetic-fbclid-1" },
  ...over,
});

describe("Meta CAPI client", () => {
  it("posts to the pinned version with test_event_code, and the token never in the URL", async () => {
    const outcome = await client().send([event()]);
    expect(outcome).toMatchObject({ status: "accepted", eventsReceived: 1, httpStatus: 200 });
    expect(outcome.traceId).toMatch(/^FAKE-/);
    expect(fake.requests[0]).toMatchObject({
      path: "/v27.0/100000000000001/events",
      testEventCode: "TEST1",
    });
    expect(JSON.stringify(outcome)).not.toContain("fake-token");
  });

  it("can't be built without a test event code", () => {
    expect(() => client({ testEventCode: "" })).toThrow(/testEventCode/);
  });

  it("keeps the fake's invalid-request error as it came (an invalid lead_id)", async () => {
    const outcome = await client().send([
      event({ user_data: { lead_id: "not-a-lead-id" } as never }),
    ]);
    expect(outcome).toMatchObject({ status: "rejected", errorClass: "bad_data", httpStatus: 400 });
    expect(outcome.response).toMatchObject({
      error: { message: "Invalid parameter", type: "OAuthException", code: 100 },
    });
  });

  it("deduplicates a resent event_id + event_name (the fake, as documented)", async () => {
    await client().send([event()]);
    await client().send([event()]);
    expect(fake.stored.size).toBe(1);
  });

  it("calls a timeout unknown, never failed or accepted", async () => {
    fake.failNext("hang");
    expect(await client({ timeoutMs: 100 }).send([event()])).toMatchObject({
      status: "unknown",
      httpStatus: null,
      response: null,
    });
  });

  it.each([
    [500, { error: { code: 1 } }, "unknown", "transient"],
    [200, { ok: true }, "unknown", "unclassified"],
    [429, { error: { code: 4 } }, "rejected", "rate_limited"],
    [400, { error: { code: 80004 } }, "rejected", "rate_limited"],
    [401, { error: { code: 190 } }, "rejected", "auth"],
    [403, { error: { code: 200 } }, "rejected", "config"],
    [400, { error: { code: 2, is_transient: true } }, "rejected", "transient"],
    [400, { error: { code: 368 } }, "rejected", "retry_later"],
    [400, { error: { code: 506 } }, "rejected", "duplicate"],
    [400, { error: { code: 100, error_subcode: 33 } }, "rejected", "config"],
    [400, { error: { code: 190, error_subcode: 463 } }, "rejected", "auth"],
    [400, { error: { code: 341 } }, "rejected", "rate_limited"],
    [400, { error: { code: 1609005 } }, "rejected", "unclassified"],
  ])("reads HTTP %s as %s", async (status, body, expected, errorClass) => {
    fake.failNext({ status, body });
    expect(await client().send([event()])).toMatchObject({ status: expected, errorClass });
  });

  it("reports fewer events_received than sent as partial", async () => {
    fake.failNext({ status: 200, body: { events_received: 1 } });
    expect(await client().send([event(), event({ event_id: "e2" })])).toMatchObject({
      status: "partial",
    });
  });

  it("masks every identifier for the ledger, in the request and in an echoing answer", async () => {
    const sent = event({
      event_source_url: "https://quillmark.example.com/demo?gclid=synthetic-gclid-9",
      user_data: { em: ["a".repeat(64)], fbc: "fb.1.1.synthetic-fbclid-1", fbp: "fb.1.1.2" },
    });
    const request = { data: [sent], test_event_code: "TEST1" };
    const redacted = JSON.stringify(redactMetaRequest(request));
    expect(redacted).not.toMatch(/a{64}|fb\.1\.|gclid|TEST1/);
    expect(redacted).toContain("https://quillmark.example.com/demo");
    expect(scrubMetaResponse({ error: { message: `bad ${"a".repeat(64)}` } }, request)).toEqual({
      error: { message: "bad <redacted>" },
    });
  });
});

describe("Retry-After", () => {
  it("is read from a refusal, which stays rate_limited", async () => {
    const fetch = async () =>
      new Response(JSON.stringify({ error: { code: 17 } }), {
        status: 429,
        headers: { "retry-after": "120" },
      });
    expect(await client({ fetch }).send([event()])).toMatchObject({
      status: "rejected",
      errorClass: "rate_limited",
      retryAfterMs: 120_000,
    });
  });
});

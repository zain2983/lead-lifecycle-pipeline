import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildTikTokEvent,
  classifyTikTokError,
  createTikTokClient,
  scrubTikTokResponse,
  type TikTokEvent,
} from "../src/index.ts";
import { startFakeTikTok } from "../src/testing/fake-tiktok.ts";

const config = {
  pixelCode: "FAKEPIXEL1",
  accessToken: "fake-tiktok-token",
  testEventCode: "TEST1",
};
let fake: Awaited<ReturnType<typeof startFakeTikTok>>;

beforeAll(async () => {
  fake = await startFakeTikTok(config);
});
afterAll(() => fake.close());

// Long enough for a slow CI runner; only the hang test shortens it.
const client = (over: Partial<typeof config> = {}, timeoutMs = 10_000) =>
  createTikTokClient({ ...config, ...over, baseUrl: fake.url, timeoutMs });

function event(ttclid = "synthetic-ttclid-1"): TikTokEvent {
  const built = buildTikTokEvent({
    eventId: "event-1",
    action: "lead",
    sensitive: false,
    websiteEvent: true,
    eventTime: new Date(),
    value: 104,
    pageUrl: "https://saas.example.com/demo",
    user: { ttclid },
  });
  if (!built.ok) throw new Error(built.problems.join());
  return built.event;
}

describe("the client against the fake", () => {
  it("reads code 0 as accepted, sends the test code, and a repeat is stored once", async () => {
    for (let i = 0; i < 2; i++) {
      expect(await client().send([event()])).toMatchObject({ status: "accepted" });
    }
    expect(fake.stored.size).toBe(1);
    expect(fake.requests[0]?.testEventCode).toBe("TEST1");
  });

  it("reads a non-zero code as rejected, with TikTok's words", async () => {
    expect(await client({ accessToken: "wrong" }).send([event()])).toMatchObject({
      status: "rejected",
      errorClass: "auth",
      reason: expect.stringContaining("code 40105"),
    });
    expect(await client({ pixelCode: "OTHERPIXEL" }).send([event()])).toMatchObject({
      status: "rejected",
      errorClass: "config",
    });
  });

  it("reads 20001 as partial", async () => {
    fake.failNext({ status: 200, body: { code: 20001, message: "Partially successful" } });
    expect(await client().send([event()])).toMatchObject({ status: "partial" });
  });

  it("calls a timeout, an answer without a code and a server fault unknown", async () => {
    fake.failNext("hang");
    expect(await client({}, 250).send([event()])).toMatchObject({
      status: "unknown",
      httpStatus: null,
    });
    for (const answer of [
      { status: 200, body: "<html>" },
      { status: 502, body: "" },
      { status: 200, body: { code: 50000, message: "System error" } },
    ]) {
      fake.failNext(answer);
      expect(await client().send([event()])).toMatchObject({ status: "unknown" });
    }
  });

  it("sends nothing with a real-looking click ID, and can't be built without a test code", async () => {
    const before = fake.requests.length;
    expect(await client().send([event("E.C.P.real")])).toMatchObject({ status: "invalid" });
    expect(fake.requests.length).toBe(before);
    expect(() => client({ testEventCode: "" })).toThrow(TypeError);
  });

  it("scrubs echoed values", () => {
    const request = {
      event_source: "web" as const,
      event_source_id: config.pixelCode,
      test_event_code: "TEST999",
      data: [event("synthetic-ttclid-secret")],
    };
    const scrubbed = JSON.stringify(
      scrubTikTokResponse({ message: "bad synthetic-ttclid-secret for FAKEPIXEL1" }, request),
    );
    expect(scrubbed).not.toContain("secret");
    expect(scrubbed).not.toContain("FAKEPIXEL1");
  });
});

describe("classifyTikTokError", () => {
  it.each([
    [40100, "rate_limited"],
    [40133, "rate_limited"],
    [40105, "auth"],
    [40001, "config"],
    [40002, "bad_data"],
    [40050, "duplicate"],
    [40202, "transient"],
    [50000, "transient"],
    [60001, "retry_later"],
    [49999, "unclassified"],
  ])("code %i is %s", (code, expected) => {
    expect(classifyTikTokError(200, code)).toBe(expected);
  });

  it("reads HTTP statuses without a code", () => {
    expect(classifyTikTokError(429, null)).toBe("rate_limited");
    expect(classifyTikTokError(401, null)).toBe("auth");
    expect(classifyTikTokError(503, null)).toBe("transient");
    expect(classifyTikTokError(400, null)).toBe("unclassified");
  });
});

describe("Retry-After", () => {
  it("is read from a refusal, which stays rate_limited", async () => {
    const answer = async () =>
      new Response(JSON.stringify({ code: 40100, message: "too many requests" }), {
        status: 429,
        headers: { "retry-after": "60" },
      });
    const limited = createTikTokClient({ ...config, fetch: answer });
    expect(await limited.send([event()])).toMatchObject({
      status: "rejected",
      errorClass: "rate_limited",
      retryAfterMs: 60_000,
    });
  });
});

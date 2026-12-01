import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildAdjustmentRequest,
  buildApplyRequest,
  classifyMicrosoftError,
  createMicrosoftAdsClient,
  MicrosoftAuthError,
  microsoftTokenSource,
  scrubMicrosoftResponse,
} from "../src/index.ts";
import { startFakeMicrosoft } from "../src/testing/fake-microsoft.ts";

const account = { customerId: "111", customerAccountId: "222", developerToken: "fake-dev-token" };
let fake: Awaited<ReturnType<typeof startFakeMicrosoft>>;

beforeAll(async () => {
  fake = await startFakeMicrosoft({ ...account, goals: ["synthetic_lead"] });
});
afterAll(() => fake.close());

const tokens = (refreshToken = fake.refreshToken) =>
  microsoftTokenSource({
    clientId: "id",
    clientSecret: "secret",
    refreshToken,
    tokenUrl: fake.tokenUrl,
  });
const client = (over: Partial<Parameters<typeof createMicrosoftAdsClient>[0]> = {}) =>
  createMicrosoftAdsClient({
    ...account,
    tokens: tokens(),
    baseUrl: fake.url,
    // Long enough for a slow CI runner; only the hang test shortens it.
    timeoutMs: 10_000,
    ...over,
  });

const request = (msclkid = "synthetic-msclkid-1", action: "lead" | "mql" = "lead") => {
  const built = buildApplyRequest({
    action,
    sensitive: false,
    eventTime: new Date(Date.now() - 3_600_000),
    value: 104,
    msclkid,
  });
  if (!built.ok) throw new Error(built.problems.join());
  return built.request;
};

describe("the client against the fake", () => {
  it("reads empty PartialErrors as accepted, and a repeat is stored once", async () => {
    const body = request();
    for (let i = 0; i < 2; i++) {
      expect(await client().apply(body)).toMatchObject({ status: "accepted", httpStatus: 200 });
    }
    expect(fake.stored.size).toBe(1);
  });

  it("reads a partial error as rejected, with its class and Microsoft's words", async () => {
    expect(await client().apply(request("synthetic-msclkid-2", "mql"))).toMatchObject({
      status: "rejected",
      errorClass: "config",
      reason: expect.stringContaining("5606 OfflineConversionNameInvalid"),
    });
  });

  it("sends an adjustment to its own operation", async () => {
    const built = buildAdjustmentRequest({
      action: "lead",
      sensitive: false,
      eventTime: new Date(Date.now() - 2 * 3_600_000),
      msclkid: "synthetic-msclkid-1",
      adjustmentTime: new Date(Date.now() - 3_600_000),
      type: "retract",
    });
    if (!built.ok) throw new Error(built.problems.join());
    expect(await client().adjust(built.request)).toMatchObject({ status: "accepted" });
    expect(fake.adjustments).toHaveLength(1);
  });

  it("calls a timeout unknown", async () => {
    fake.failNext("hang");
    expect(await client({ timeoutMs: 250 }).apply(request())).toMatchObject({
      status: "unknown",
      errorClass: "transient",
      httpStatus: null,
    });
  });

  it("calls an unreadable 200 unknown, and a bare server error too", async () => {
    fake.failNext({ status: 200, body: "<html>" });
    expect(await client().apply(request())).toMatchObject({ status: "unknown" });
    fake.failNext({ status: 503, body: "" });
    expect(await client().apply(request())).toMatchObject({
      status: "unknown",
      errorClass: "transient",
    });
  });

  it("retries once with a fresh token when it expired", async () => {
    fake.failNext({
      status: 500,
      body: { Errors: [{ Code: 109, ErrorCode: "AuthenticationTokenExpired" }] },
    });
    const before = fake.requests.length;
    expect(await client().apply(request())).toMatchObject({ status: "accepted" });
    expect(fake.requests.length - before).toBe(2);
  });

  it("classes a wrong developer token as auth, and a wrong account as config", async () => {
    expect(await client({ developerToken: "wrong" }).apply(request())).toMatchObject({
      status: "rejected",
      errorClass: "auth",
    });
    expect(await client({ customerAccountId: "999" }).apply(request())).toMatchObject({
      status: "rejected",
      errorClass: "config",
    });
  });

  it("sends nothing without a token, or with a real-looking click ID", async () => {
    const before = fake.requests.length;
    await expect(client({ tokens: tokens("revoked") }).apply(request())).rejects.toBeInstanceOf(
      MicrosoftAuthError,
    );
    expect(await client().apply(request("0123456789abcdef"))).toMatchObject({
      status: "invalid",
    });
    expect(fake.requests.length).toBe(before);
  });

  it("scrubs an echoed click ID", () => {
    const body = request("synthetic-msclkid-secret");
    expect(
      JSON.stringify(scrubMicrosoftResponse({ Message: "bad synthetic-msclkid-secret" }, body)),
    ).not.toContain("secret");
  });
});

describe("classifyMicrosoftError", () => {
  const fault = (...codes: number[]) => ({ OperationErrors: codes.map((Code) => ({ Code })) });

  it.each([
    [117, "rate_limited"],
    [105, "auth"],
    [106, "config"],
    [5603, "bad_data"],
    [5604, "bad_data"],
    [5606, "config"],
    [5612, "transient"],
    [5613, "config"],
    [5615, "retry_later"],
    [5617, "bad_data"],
    [0, "transient"],
    [4242, "unclassified"],
  ])("code %i is %s", (code, expected) => {
    expect(classifyMicrosoftError(200, { PartialErrors: [{ Code: code }] })).toBe(expected);
  });

  it("puts what a person must fix first, and reads HTTP statuses without codes", () => {
    expect(classifyMicrosoftError(500, fault(0, 105))).toBe("auth");
    expect(classifyMicrosoftError(429, "")).toBe("rate_limited");
    expect(classifyMicrosoftError(401, "")).toBe("auth");
    expect(classifyMicrosoftError(502, "<html>")).toBe("transient");
    expect(classifyMicrosoftError(400, {})).toBe("unclassified");
  });
});

describe("Retry-After", () => {
  const limited = async () =>
    new Response(JSON.stringify({ Errors: [{ Code: 117 }] }), {
      status: 429,
      headers: { "retry-after": "90" },
    });
  const rateLimited = { errorClass: "rate_limited", retryAfterMs: 90_000 };

  it("is read from a refusal, which stays rate_limited", async () => {
    const outcome = await client({
      fetch: limited,
      tokens: { get: async () => "t", invalidate: () => {} },
    }).apply(request());
    expect(outcome).toMatchObject({ status: "rejected", ...rateLimited });
  });

  it("is read from the token endpoint", async () => {
    const source = microsoftTokenSource({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: "refresh",
      fetch: limited,
    });
    await expect(source.get()).rejects.toMatchObject(rateLimited);
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refreshTokenSource } from "../src/auth.ts";
import { createDataManagerClient } from "../src/client.ts";
import type { GoogleConversion } from "../src/payload.ts";
import {
  describeOutcome,
  nextPollDelaySeconds,
  onlyTooRecentClick,
  readRequestStatus,
  rowOutcomes,
  TOO_RECENT_CLICK,
} from "../src/status.ts";
import { startFakeDataManager } from "../src/testing/fake-datamanager.ts";

// The client against the in-process fake (not Google).
let fake: Awaited<ReturnType<typeof startFakeDataManager>>;
beforeEach(async () => {
  fake = await startFakeDataManager();
});
afterEach(() => fake.close());

const destination = { loginAccountId: "1", operatingAccountId: "2", conversionActionId: "3" };
const conversion = (id = "e1"): GoogleConversion => ({
  eventId: id,
  eventTime: new Date(Date.now() - 60_000),
  value: 260,
  clickIds: { gclid: `synthetic-gclid-${id}` },
  consent: { adUserData: "granted", adPersonalization: "granted" },
});
const client = (over: { timeoutMs?: number; refreshToken?: string } = {}) =>
  createDataManagerClient({
    baseUrl: fake.url,
    timeoutMs: over.timeoutMs,
    tokens: refreshTokenSource({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: over.refreshToken ?? fake.refreshToken,
      tokenUrl: fake.tokenUrl,
    }),
  });

async function ingestAndPoll() {
  const sent = await client().ingest(destination, [conversion()], { validateOnly: false });
  if (sent.status !== "processing") throw new Error(sent.status);
  const answer = await client().retrieveStatus(sent.requestId);
  if (answer.status !== "answered") throw new Error(answer.reason);
  return answer.outcome;
}

describe("Data Manager client", () => {
  it("validates without ingesting, then ingests and gets a requestId", async () => {
    expect(
      await client().ingest(destination, [conversion()], { validateOnly: true }),
    ).toMatchObject({ status: "validated", httpStatus: 200 });
    const sent = await client().ingest(destination, [conversion()], { validateOnly: false });
    expect(sent).toMatchObject({ status: "processing", requestId: "FAKE-request-1" });
    expect(fake.ingests.map((i) => i.validateOnly)).toEqual([true, false]);
    expect(JSON.stringify(sent)).not.toContain(fake.accessToken);
  });

  it("sends nothing when local validation or the ingest rule refuses", async () => {
    const outcome = await client().ingest(
      destination,
      [conversion(), { ...conversion("e2"), clickIds: { gclid: "not-synthetic" } }],
      { validateOnly: true },
    );
    expect(outcome.status).toBe("invalid");
    expect(fake.ingests).toEqual([]);
  });

  it.each([
    ["SUCCESS", "accepted", "SUCCESS"],
    ["PARTIAL_SUCCESS", "partial", "PARTIAL_SUCCESS: PROCESSING_ERROR_REASON_CLICK_NOT_FOUND x1"],
    ["FAILED", "rejected", "FAILED: PROCESSING_ERROR_REASON_INVALID_GCLID x1"],
    ["TOO_RECENT_CLICK", "rejected", `FAILED: ${TOO_RECENT_CLICK} x1`],
    ["PROCESSING", "pending", "PROCESSING"],
  ] as const)("reads %s", async (result, state, words) => {
    fake.willAnswer(result);
    const outcome = await ingestAndPoll();
    expect(outcome.state).toBe(state);
    expect(describeOutcome(outcome)).toBe(words);
    expect(onlyTooRecentClick(outcome)).toBe(result === "TOO_RECENT_CLICK");
  });

  it("calls a timeout or a 5xx unknown, and a 400 rejected with Google's error", async () => {
    fake.failNext("/v1/events:ingest", "hang");
    expect(
      await client({ timeoutMs: 100 }).ingest(destination, [conversion()], { validateOnly: false }),
    ).toMatchObject({ status: "unknown", httpStatus: null });
    fake.failNext("/v1/events:ingest", { status: 503, body: "unavailable" });
    expect(
      await client().ingest(destination, [conversion()], { validateOnly: false }),
    ).toMatchObject({ status: "unknown", errorClass: "transient" });
    const error = { error: { status: "INVALID_ARGUMENT", message: "bad" } };
    fake.failNext("/v1/events:ingest", { status: 400, body: error });
    expect(
      await client().ingest(destination, [conversion()], { validateOnly: false }),
    ).toMatchObject({ status: "rejected", errorClass: "bad_data", response: error });
  });

  it("says why a token refresh was refused, without the credential", async () => {
    const attempt = client({ refreshToken: "wrong-token" }).ingest(destination, [conversion()], {
      validateOnly: true,
    });
    await expect(attempt).rejects.toThrow("token refresh refused: HTTP 400 invalid_grant");
  });
});

describe("request status", () => {
  it("polls from 30 minutes, 1.3 times longer each time, at most hourly, for 24 hours", () => {
    expect([1, 2, 3, 4, 5].map((n) => nextPollDelaySeconds(n, 0))).toEqual([
      1800, 2340, 3042, 3600, 3600,
    ]);
    expect(nextPollDelaySeconds(9, 86_000)).toBe(400);
    expect(nextPollDelaySeconds(30, 86_400)).toBeNull();
  });

  it("attributes a partial batch row by row where Google gives indices", () => {
    const body = (recordIndices?: number[]) => ({
      requestStatusPerDestination: [
        {
          requestStatus: "PARTIAL_SUCCESS",
          errorInfo: {
            errorCounts: [{ reason: "R", recordCount: "1", recordIndices }],
          },
        },
      ],
    });
    const named = readRequestStatus(body([1]));
    expect(named && rowOutcomes(named, 3).map((r) => r.state)).toEqual([
      "accepted",
      "rejected",
      "accepted",
    ]);
    const unnamed = readRequestStatus(body());
    expect(unnamed && rowOutcomes(unnamed, 2).map((r) => r.state)).toEqual(["partial", "partial"]);
    expect(readRequestStatus({})).toBeNull();
  });
});

describe("Retry-After", () => {
  const limited = (retryAfter: string) =>
    new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), {
      status: 429,
      headers: { "retry-after": retryAfter },
    });
  const withFetch = (fetch: typeof globalThis.fetch) =>
    createDataManagerClient({ fetch, tokens: { get: async () => "t", invalidate: () => {} } });

  it("is read from an ingest and a status check, which stay rate_limited", async () => {
    const later = new Date(Date.now() + 120_000).toUTCString();
    const client = withFetch(async () => limited(later));
    const sent = await client.ingest(destination, [conversion()], { validateOnly: false });
    expect(sent).toMatchObject({ status: "rejected", errorClass: "rate_limited" });
    const asked = sent.status === "rejected" ? (sent.retryAfterMs ?? 0) : 0;
    expect(asked).toBeGreaterThan(110_000);
    expect(asked).toBeLessThanOrEqual(120_000);
    expect(await withFetch(async () => limited("30")).retrieveStatus("r1")).toMatchObject({
      status: "error",
      errorClass: "rate_limited",
      retryAfterMs: 30_000,
    });
  });

  it("is read from the token endpoint", async () => {
    const tokens = refreshTokenSource({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: "refresh",
      fetch: async () => limited("45"),
    });
    await expect(tokens.get()).rejects.toMatchObject({
      errorClass: "rate_limited",
      retryAfterMs: 45_000,
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { HubSpotApiError, HubSpotClient, type HubSpotClientOptions } from "../src/api.ts";
import { classifyHubSpotError } from "../src/errors.ts";
import { HubSpotRateLimitedError, HubSpotRateLimiter } from "../src/limiter.ts";
import { type FakeHubSpot, startFakeHubSpot } from "../src/testing/index.ts";

const GROUPS = "/crm/properties/2026-09/contacts/groups/contactinformation";
const REQUEST = { method: "GET", path: GROUPS } as const;
let fake: FakeHubSpot | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

/** A clock that moves only when something sleeps. */
function fakeClock(start = 0) {
  const clock = {
    at: start,
    sleeps: [] as number[],
    now: () => clock.at,
    sleep: async (ms: number) => {
      clock.sleeps.push(ms);
      clock.at += ms;
    },
  };
  return clock;
}

const limited = (retryAfter: string) => ({
  status: 429,
  body: { status: "error", policyName: "TEN_SECONDLY_ROLLING" },
  headers: { "retry-after": retryAfter },
});

/** Answers with `x` for every token and records when each request was sent. */
function answering(clock: ReturnType<typeof fakeClock>) {
  const sent: { at: number; auth: string | null }[] = [];
  const send: typeof fetch = async (_url, init) => {
    sent.push({ at: clock.at, auth: new Headers(init?.headers).get("authorization") });
    return new Response("{}", { status: 200 });
  };
  return { sent, send };
}

describe("one limiter per HubSpot account per process", () => {
  const BUDGET = { maxRequests: 3, windowMs: 1_000 };

  it("is shared by every client of an account, and by no other account", async () => {
    const clock = fakeClock();
    const { sent, send } = answering(clock);
    const make = (token: string, baseUrl = "https://shared.test") =>
      new HubSpotClient({ token, baseUrl, fetch: send, rateLimit: BUDGET, ...clock });
    // A new client for every request, as `clientFor` makes them.
    for (let i = 0; i < 7; i++) await make("account-a").request(REQUEST);
    expect(sent.map((s) => s.at)).toEqual([0, 0, 0, 1_000, 1_000, 1_000, 2_000]);

    await make("account-b").request(REQUEST);
    await make("account-a", "https://elsewhere.test").request(REQUEST);
    expect(sent.slice(7).map((s) => s.at)).toEqual([2_000, 2_000]);
  });

  it("counts OAuth clients by portal", async () => {
    const clock = fakeClock();
    const { sent, send } = answering(clock);
    const make = (account: string) =>
      new HubSpotClient({
        auth: { type: "oauth", account, getAccessToken: async () => account, invalidate: () => {} },
        baseUrl: "https://oauth.test",
        fetch: send,
        rateLimit: { maxRequests: 1, windowMs: 1_000 },
        ...clock,
      });
    await make("1").request(REQUEST);
    await make("2").request(REQUEST);
    await make("1").request(REQUEST);
    expect(sent.map((s) => s.at)).toEqual([0, 0, 1_000]);
  });

  it("never sends more than the budget in any window, however many callers wait", async () => {
    const times: number[] = [];
    const limiter = new HubSpotRateLimiter({ maxRequests: 4, windowMs: 100 });
    const send: typeof fetch = async () => {
      times.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
      return new Response("{}", { status: 200 });
    };
    await Promise.all(
      Array.from({ length: 20 }, () =>
        new HubSpotClient({ token: "t", fetch: send, limiter }).request(REQUEST),
      ),
    );
    expect(times).toHaveLength(20);
    // The fifth request after any one is at least a window later.
    const gaps = times.slice(4).map((at, i) => at - (times[i] as number));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(99);
  });

  it("frees the slot of a request that got no answer", async () => {
    const limiter = new HubSpotRateLimiter({ maxRequests: 1, windowMs: 10 });
    let calls = 0;
    const send: typeof fetch = async () => {
      if (calls++ === 0) throw new TypeError("fetch failed");
      return new Response("{}", { status: 200 });
    };
    const client = new HubSpotClient({ token: "t", fetch: send, limiter, sleep: async () => {} });
    await expect(client.request(REQUEST)).resolves.toMatchObject({ status: 200 });
  });

  it("doesn't hold the slot through the backoff after no answer", async () => {
    const limiter = new HubSpotRateLimiter({ maxRequests: 1, windowMs: 10 });
    let calls = 0;
    const send: typeof fetch = async () => {
      if (calls++ === 0) throw new TypeError("fetch failed");
      return new Response("{}", { status: 200 });
    };
    let endBackoff = () => {};
    const sleep = (ms: number) =>
      // The limiter's own short waits pass; the backoff (250 ms and up) waits to be let go.
      new Promise<void>((resolve) => {
        if (ms < 100) setTimeout(resolve, ms);
        else endBackoff = resolve;
      });
    const first = new HubSpotClient({ token: "t", fetch: send, limiter, sleep }).request(REQUEST);
    const second = new HubSpotClient({ token: "t", fetch: send, limiter }).request(REQUEST);
    await expect(second).resolves.toMatchObject({ status: 200 });
    endBackoff();
    await expect(first).resolves.toMatchObject({ status: 200 });
  });

  it("stops waiting when the caller's signal aborts, and sends nothing", async () => {
    const limiter = new HubSpotRateLimiter({ maxRequests: 1, windowMs: 60_000 });
    const clock = fakeClock();
    const { sent, send } = answering(clock);
    const base: HubSpotClientOptions = { token: "t", fetch: send, limiter };
    await new HubSpotClient(base).request(REQUEST);
    const abort = new AbortController();
    const waiting = new HubSpotClient({ ...base, signal: abort.signal }).request(REQUEST);
    setTimeout(() => abort.abort(new Error("deadline")), 10);
    await expect(waiting).rejects.toThrow("deadline");
    expect(sent).toHaveLength(1);
  });
});

describe("Retry-After", () => {
  const client = (url: string, clock: ReturnType<typeof fakeClock>, over = {}) =>
    new HubSpotClient({
      token: "t",
      baseUrl: url,
      limiter: new HubSpotRateLimiter({ maxRequests: 100, windowMs: 1_000 }),
      random: () => 0,
      ...clock,
      ...over,
    });

  it.each([
    ["seconds", () => "12"],
    ["an HTTP date", (now: number) => new Date(now + 12_000).toUTCString()],
  ])("waits at least as long as a 429 asks (%s)", async (_name, header) => {
    fake = await startFakeHubSpot({ token: "t" });
    const clock = fakeClock(Date.parse("2026-12-01T10:00:00Z"));
    const from = clock.at;
    fake.failNext({ path: GROUPS }, limited(header(from)), 1);
    const response = await client(fake.url, clock).request(REQUEST);
    expect(response.status).toBe(200);
    expect(clock.at - from).toBeGreaterThanOrEqual(12_000);
  });

  it("holds back the account's other requests too", async () => {
    fake = await startFakeHubSpot({ token: "t" });
    const clock = fakeClock();
    const limiter = new HubSpotRateLimiter({ maxRequests: 100, windowMs: 1_000 });
    fake.failNext({ path: GROUPS }, limited("12"), 1);
    const first = client(fake.url, clock, { limiter, maxRetries: 0 });
    await expect(first.request(REQUEST)).rejects.toMatchObject({ retryAfterMs: 12_000 });
    await client(fake.url, clock, { limiter }).request(REQUEST);
    expect(clock.sleeps).toEqual([12_000]);
  });

  it("hands a long wait to the queue, still as rate_limited, and sends nothing more meanwhile", async () => {
    fake = await startFakeHubSpot({ token: "t" });
    const clock = fakeClock();
    const limiter = new HubSpotRateLimiter({ maxRequests: 100, windowMs: 1_000 });
    fake.failNext({ path: GROUPS }, limited("600"), 1);
    const error = await client(fake.url, clock, { limiter })
      .request(REQUEST)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubSpotApiError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 600_000 });
    expect(classifyHubSpotError(error)).toBe("rate_limited");

    const sent = fake.requests.length;
    const next = await client(fake.url, clock, { limiter })
      .request(REQUEST)
      .catch((e: unknown) => e);
    expect(next).toBeInstanceOf(HubSpotRateLimitedError);
    expect(next).toMatchObject({ retryAfterMs: 600_000 });
    expect(classifyHubSpotError(next)).toBe("rate_limited");
    expect(fake.requests).toHaveLength(sent);
    expect(clock.sleeps).toEqual([]);
  });
});

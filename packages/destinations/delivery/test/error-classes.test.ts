import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFER_MS, MAX_DEFERRALS, RetryableDeliveryError } from "../src/deliver.ts";
import { startWorld, type World } from "./helpers.ts";

// What each error class does to a row and to its job (fakes).
let world: World;
beforeEach(async () => {
  world = await startWorld();
});
afterEach(() => world.close());

const sql = async () => {
  const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
  return world.change({ objectId: contact.id });
};
const meta = (status: number, code: number) => ({ status, body: { error: { code } } });

describe("retry only what the class says is retryable", () => {
  it.each([
    [400, 100, "bad_data"],
    [401, 190, "auth"],
    [403, 200, "config"],
    [418, 999, "unclassified"],
  ])("HTTP %s code %s (%s): rejected, stored on the attempt, not retried", async (s, c, cls) => {
    const job = await sql();
    world.meta.failNext(meta(s, c));
    const result = await world.run("meta", job);
    expect(result.state).toBe("rejected");
    const { attempts } = await world.rows(result.conversionEventId as string);
    expect(attempts.map((a) => [a.status, a.errorClass])).toEqual([["rejected", cls]]);
    expect(world.scheduled).toEqual([]);
  });

  it("records a duplicate as duplicate", async () => {
    const job = await sql();
    world.meta.failNext(meta(400, 506));
    expect(await world.run("meta", job)).toMatchObject({ state: "duplicate" });
    await world.run("meta", job);
    expect(world.meta.requests).toHaveLength(1);
  });

  it("defers retry_later by hours instead of burning the queue's retries, then gives up", async () => {
    const job = await sql();
    for (let i = 0; i < MAX_DEFERRALS; i++) world.meta.failNext(meta(400, 368));
    const first = await world.run("meta", job);
    expect(first.state).toBe("pending");
    expect(world.scheduled[0]?.startAfter.getTime()).toBe(world.clock.now.getTime() + DEFER_MS);
    for (let i = 1; i < MAX_DEFERRALS; i++) await world.runNext("meta");
    const { status, attempts } = await world.rows(first.conversionEventId as string);
    expect(attempts).toHaveLength(MAX_DEFERRALS);
    expect(status[0]).toMatchObject({ state: "rejected" });
    expect(status[0]?.reason).toContain("given up");
    expect(world.scheduled).toEqual([]);
  });

  it("keeps an unanswered send unknown when the retry is refused for auth", async () => {
    const job = await sql();
    world.meta.failNext("hang");
    await expect(world.run("meta", job)).rejects.toThrow(RetryableDeliveryError);
    world.meta.failNext(meta(401, 190));
    expect(await world.run("meta", job)).toMatchObject({ state: "unknown" });
  });

  it("ends a refused Google token as rejected auth, with no attempt: nothing was sent", async () => {
    const job = await sql();
    world.google.failNext("/token", { status: 400, body: { error: "invalid_grant" } });
    const result = await world.run("google", job);
    expect(result).toMatchObject({ state: "rejected" });
    expect(result.reason).toContain("auth: token refresh refused: HTTP 400 invalid_grant");
    expect((await world.rows(result.conversionEventId as string)).attempts).toEqual([]);
    expect(world.google.ingests).toEqual([]);
  });

  it("releases the claim and retries when the token endpoint is down", async () => {
    const job = await sql();
    world.google.failNext("/token", { status: 503, body: {} });
    await expect(world.run("google", job)).rejects.toThrow(RetryableDeliveryError);
    expect(await world.run("google", job)).toMatchObject({ reason: "processing" });
  });

  it("calls a processing answer of 'already uploaded' duplicate", async () => {
    const job = await sql();
    const sent = await world.run("google", job);
    world.google.failNext("/v1/requestStatus:retrieve", {
      status: 200,
      body: {
        requestStatusPerDestination: [
          {
            requestStatus: "FAILED",
            errorInfo: {
              errorCounts: [
                { reason: "PROCESSING_ERROR_REASON_DUPLICATE_TRANSACTION_ID", recordCount: "1" },
              ],
            },
          },
        ],
      },
    });
    expect(await world.runNext()).toMatchObject({ state: "duplicate" });
    const { status } = await world.rows(sent.conversionEventId as string);
    expect(status[0]?.state).toBe("duplicate");
  });

  it("dead-letters a HubSpot failure no retry fixes, with its class; retries the others", async () => {
    const job = await sql();
    world.hubspot.failNext({ path: /./ }, { status: 403, body: { status: "error" } });
    await expect(world.run("meta", job)).rejects.toMatchObject({
      name: "PermanentJobError",
      errorClass: "config",
    });
    world.hubspot.failNext({ path: /./ }, { status: 429, body: { policyName: "DAILY" } });
    await expect(world.run("meta", job)).rejects.toMatchObject({
      name: "RetryableDeliveryError",
      errorClass: "retry_later",
    });
  });

  it("carries a Retry-After to the queue's retry, from a platform and from HubSpot", async () => {
    const job = await sql();
    world.meta.failNext({ ...meta(429, 17), headers: { "retry-after": "120" } });
    await expect(world.run("meta", job)).rejects.toMatchObject({
      name: "RetryableDeliveryError",
      errorClass: "rate_limited",
      retryAfterMs: 120_000,
    });
    world.hubspot.failNext(
      { path: /./ },
      { status: 429, body: { policyName: "DAILY" }, headers: { "retry-after": "3600" } },
    );
    await expect(world.run("google", job)).rejects.toMatchObject({
      errorClass: "retry_later",
      retryAfterMs: 3_600_000,
    });
  });

  it("defers a retry_later answer at least as long as it asks", async () => {
    const job = await sql();
    const asked = 2 * DEFER_MS;
    world.meta.failNext({ ...meta(400, 368), headers: { "retry-after": String(asked / 1000) } });
    await world.run("meta", job);
    expect(world.scheduled[0]?.startAfter.getTime()).toBe(world.clock.now.getTime() + asked);
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HubSpotClient } from "../src/api.ts";
import { pingAccount } from "../src/ping.ts";
import { parseAccounts } from "../src/seed.ts";
import { type FakeHubSpot, startFakeHubSpot } from "../src/testing/index.ts";

let hubspot: FakeHubSpot;
beforeEach(async () => {
  hubspot = await startFakeHubSpot({ token: "fake-service-key" });
});
afterEach(async () => {
  await hubspot.close();
});

const client = (baseUrl = hubspot.url, token = "fake-service-key") =>
  new HubSpotClient({ token, baseUrl, maxRetries: 0, timeoutMs: 500 });

describe("hs:ping", () => {
  it("makes exactly one read-only GET", async () => {
    expect(await pingAccount("demo", client())).toEqual({
      account: "demo",
      outcome: "ok",
      status: 200,
    });
    expect(hubspot.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("reports HubSpot's own error as failed, without retrying", async () => {
    const result = await pingAccount("eval", client(hubspot.url, "wrong-key"));
    expect(result).toMatchObject({ account: "eval", outcome: "failed", status: 401 });
    expect(result.error).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain("wrong-key");
    expect(hubspot.requests).toHaveLength(1);
  });

  it("reports no answer as unknown", async () => {
    const result = await pingAccount("demo", client("http://127.0.0.1:1"));
    expect(result.outcome).toBe("unknown");
  });

  it("parses the account list", () => {
    expect(parseAccounts("demo,eval")).toEqual(["demo", "eval"]);
    expect(parseAccounts("eval, eval")).toEqual(["eval"]);
    expect(() => parseAccounts(undefined)).toThrow(/--account/);
    expect(() => parseAccounts("demo,prod")).toThrow(/--account/);
  });
});

import { describe, expect, it } from "vitest";
import { createGoHighLevelReader, type ReaderOptions } from "../src/index.ts";

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

function reader(answers: Answer[], over: Partial<ReaderOptions> = {}) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const invalidated: string[] = [];
  let issued = 0;
  const client = createGoHighLevelReader({
    tokens: {
      getAccessToken: async () => `access-${issued}`,
      invalidate: (_location, token) => {
        invalidated.push(token);
        issued++;
      },
    },
    fetch: async (url, init) => {
      requests.push({ url: String(url), headers: init?.headers as Record<string, string> });
      const answer = answers.shift() ?? { status: 500 };
      return Response.json(answer.body ?? {}, {
        status: answer.status ?? 200,
        headers: answer.headers,
      });
    },
    ...over,
  });
  return { client, requests, invalidated };
}

const contact = {
  contact: {
    id: "c1",
    locationId: "loc",
    email: " Synthetic@Example.com ",
    firstName: "Synthetic",
  },
};

describe("record reads", () => {
  it("reads a contact's address with the location's token and the API version", async () => {
    const { client, requests } = reader([{ body: contact }]);
    expect(await client.contact("loc", "c1")).toEqual({ email: "synthetic@example.com" });
    expect(requests[0]?.url).toBe("https://services.leadconnectorhq.com/contacts/c1");
    expect(requests[0]?.headers).toMatchObject({ authorization: "Bearer access-0", version: "v3" });
  });

  it("reads an opportunity's contact and amount", async () => {
    const { client } = reader([
      { body: { opportunity: { locationId: "loc", contactId: "c1", monetaryValue: 500 } } },
    ]);
    expect(await client.opportunity("loc", "o1")).toEqual({ contactId: "c1", monetaryValue: 500 });
  });

  it("answers null for a record that isn't there", async () => {
    expect(await reader([{ status: 404 }]).client.contact("loc", "c1")).toBeNull();
  });

  it("refuses another location's record and an ID that isn't one", async () => {
    const other = reader([{ body: { contact: { locationId: "else" } } }]);
    await expect(other.client.contact("loc", "c1")).rejects.toThrow(/another location/);
    const path = reader([]);
    await expect(path.client.contact("loc", "../users")).rejects.toMatchObject({
      errorClass: "bad_data",
    });
    expect(path.requests).toEqual([]);
  });

  it("refreshes a refused token once", async () => {
    const once = reader([{ status: 401 }, { body: contact }]);
    expect(await once.client.contact("loc", "c1")).toMatchObject({});
    expect(once.invalidated).toEqual(["access-0"]);
    const twice = reader([{ status: 401 }, { status: 401 }]);
    await expect(twice.client.contact("loc", "c1")).rejects.toMatchObject({ errorClass: "auth" });
    expect(twice.requests).toHaveLength(2);
  });

  it("takes the wait from a 429's own headers", async () => {
    const burst = reader([{ status: 429, headers: { "x-ratelimit-remaining": "0" } }]);
    await expect(burst.client.contact("loc", "c1")).rejects.toMatchObject({
      errorClass: "rate_limited",
      retryAfterMs: 10_000,
    });
    const daily = reader([
      {
        status: 429,
        headers: { "x-ratelimit-daily-remaining": "0", "x-ratelimit-daily-reset": "52341000" },
      },
    ]);
    await expect(daily.client.contact("loc", "c1")).rejects.toMatchObject({
      errorClass: "retry_later",
      retryAfterMs: 52_341_000,
    });
  });

  it("keeps each location inside its budget", async () => {
    let clock = 0;
    const waits: number[] = [];
    const { client } = reader([{ body: contact }, { body: contact }], {
      rateLimit: { maxRequests: 1, windowMs: 10_000 },
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    await client.contact("loc", "c1");
    await client.contact("loc", "c1");
    expect(waits).toEqual([10_000]);
  });

  it("classifies the other failures, quoting nothing", async () => {
    for (const [status, errorClass] of [
      [403, "config"],
      [422, "bad_data"],
      [503, "transient"],
    ] as const) {
      const { client } = reader([{ status, body: { message: "synthetic@example.com" } }]);
      const error = await client.contact("loc", "c1").catch((e: Error) => e);
      expect(error).toMatchObject({ errorClass, message: `HighLevel answered ${status}` });
    }
  });
});

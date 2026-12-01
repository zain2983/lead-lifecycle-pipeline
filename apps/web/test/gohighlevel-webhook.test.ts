import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { type FixtureEvent, fakeId, testKeyPair, webhookBody } from "@repo/crm-gohighlevel/testing";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/webhooks/gohighlevel/route.ts";
import { MAX_BODY_BYTES } from "../lib/gohighlevel/webhook.ts";
import { RATE_LIMITS } from "../lib/rate-limit.ts";

// The route module against the real Postgres and queue, signed with a key pair made here.
const pair = testKeyPair();
let prisma: PrismaClient;
let logged: string[];
let locationId: string;

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(() => {
  locationId = fakeId();
  logged = [];
  vi.stubEnv("GHL_WEBHOOK_PUBLIC_KEY", pair.publicKeyPem.replaceAll("\n", "\\n"));
  vi.stubEnv("GHL_LOCATION_IDS", locationId);
  vi.stubEnv("GHL_APP_ID", "");
  vi.stubEnv("RATE_LIMIT_SCALE", "");
  vi.stubEnv("VERCEL", "");
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line) => void logged.push(String(line)));
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const address = () => `203.0.${randomInt(256)}.${randomInt(256)}-${randomUUID()}`;

function request(
  rawBody: string,
  options: { signature?: string | null; ip?: string; headers?: Record<string, string> } = {},
) {
  const signature = options.signature === undefined ? pair.sign(rawBody) : options.signature;
  return new Request("http://localhost:3100/api/webhooks/gohighlevel", {
    method: "POST",
    body: rawBody,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": options.ip ?? address(),
      ...(signature === null ? {} : { "x-ghl-signature": signature }),
      ...options.headers,
    },
  });
}

const body = (over: Partial<FixtureEvent> = {}) =>
  JSON.stringify(
    webhookBody({
      type: "OpportunityStageUpdate",
      locationId,
      id: fakeId(),
      fields: { contactId: fakeId(), pipelineId: "p", pipelineStageId: "s", status: "open" },
      ...over,
    }),
  );

const send = async (rawBody: string, options?: Parameters<typeof request>[1]) => {
  const response = await POST(request(rawBody, options));
  return { status: response.status, body: await response.json() };
};
const stored = () => prisma.goHighLevelEvent.findMany({ where: { locationId } });
const jobs = async () => {
  const ids = (await stored()).map((row) => row.id.toString());
  return prisma.$queryRaw<{ name: string }[]>`
    SELECT name FROM pgboss.job WHERE data->>'ghlChangeId' = ANY(${ids}::text[])`;
};

describe("POST /api/webhooks/gohighlevel", () => {
  it("is closed until the key and a location are set", async () => {
    for (const [name, value] of [
      ["GHL_WEBHOOK_PUBLIC_KEY", ""],
      ["GHL_LOCATION_IDS", ""],
      ["GHL_WEBHOOK_PUBLIC_KEY", "not a key"],
      ["GHL_LOCATION_IDS", "two words"],
    ] as const) {
      vi.stubEnv(name, value);
      expect((await send(body())).status, `${name}=${value}`).toBe(503);
      vi.unstubAllEnvs();
      vi.stubEnv("GHL_WEBHOOK_PUBLIC_KEY", pair.publicKeyPem);
      vi.stubEnv("GHL_LOCATION_IDS", locationId);
    }
    expect(await stored()).toEqual([]);
  });

  it("stores a signed delivery once and queues one job", async () => {
    const raw = body();
    expect(await send(raw)).toEqual({ status: 200, body: { ok: true, stored: true, queued: 1 } });
    expect(await send(raw)).toEqual({ status: 200, body: { ok: true, stored: false, queued: 0 } });
    expect(await stored()).toHaveLength(1);
    expect(await jobs()).toEqual([{ name: "conversion-record" }]);
  });

  it("refuses a bad, missing or legacy-only signature before reading the body", async () => {
    const raw = body();
    for (const options of [
      { signature: testKeyPair().sign(raw) },
      { signature: pair.sign(`${raw} `) },
      { signature: null },
      { signature: null, headers: { "x-wh-signature": "legacy" } },
    ]) {
      const answer = await send(raw, options);
      expect(answer).toMatchObject({ status: 401, body: { error: "invalid_signature" } });
    }
    // Unreadable and unsigned is a signature failure, not a parse error.
    expect((await send("{", { signature: null })).status).toBe(401);
    expect(await stored()).toEqual([]);
  });

  it("refuses a stale signed body, and one from the future", async () => {
    for (const [offset, reason] of [
      [-25 * 60 * 60_000, "stale"],
      [10 * 60_000, "from_the_future"],
    ] as const) {
      const answer = await send(body({ at: new Date(Date.now() + offset) }));
      expect(answer).toEqual({
        status: 401,
        body: { ok: false, error: "invalid_timestamp", reason },
      });
    }
    expect(await stored()).toEqual([]);
  });

  it("drops another location's and another app's events, and types it doesn't read", async () => {
    const other = await send(body({ locationId: fakeId() }));
    expect(other).toEqual({ status: 200, body: { ok: true, ignored: "other_location" } });
    vi.stubEnv("GHL_APP_ID", "ours");
    const app = await send(
      body({ fields: { appId: "theirs", pipelineId: "p", pipelineStageId: "s" } }),
    );
    expect(app.body).toEqual({ ok: true, ignored: "other_app" });
    const type = await send(JSON.stringify({ type: "INSTALL", locationId }));
    expect(type.body).toEqual({ ok: true, ignored: "event_type" });
    expect(await stored()).toEqual([]);
  });

  it("answers 400 for a handled type it can't read, and 413 for a body past the cap", async () => {
    const { webhookId: _, ...bare } = JSON.parse(body());
    expect(await send(JSON.stringify(bare))).toMatchObject({
      status: 400,
      body: { error: "unreadable", issues: ["webhookId (invalid_type)"] },
    });
    expect((await send("x".repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
    expect(await stored()).toEqual([]);
  });

  it("logs no name, address or phone", async () => {
    await send(
      body({
        type: "ContactCreate",
        fields: { email: "log.check@example.com", name: "Logname", phone: "+12015550133" },
      }),
    );
    await send(JSON.stringify({ type: "ContactCreate", email: "log.check@example.com" }));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toMatch(/log\.check|Logname|5550133/);
  });

  it("limits refused deliveries per address, and never counts signed ones", async () => {
    const ip = address();
    const { limit } = RATE_LIMITS.gohighlevel;
    // Mid-window, so the loop can't straddle two.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.floor(Date.now() / 60_000) * 60_000 + 5_000);
    try {
      for (let i = 0; i < 5; i++) expect((await send(body(), { ip })).status).toBe(200);
      const forged = body();
      const answers = await Promise.all(
        Array.from({ length: limit }, () => send(forged, { ip, signature: null })),
      );
      expect(answers.every((a) => a.status === 401)).toBe(true);
      expect((await send(forged, { ip, signature: null })).status).toBe(429);
      expect((await send(body())).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

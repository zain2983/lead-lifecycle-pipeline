import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as collectRoute } from "../app/api/collect/route.ts";
import { POST as decideRoute } from "../app/api/console/approvals/[id]/route.ts";
import { GET as callbackRoute } from "../app/api/hubspot/oauth/callback/route.ts";
import { POST as leadRoute } from "../app/api/lead/route.ts";
import { clientAddress, RATE_LIMITS, rateLimit } from "../lib/rate-limit.ts";

// The limiter against a real Postgres. Every test uses its own addresses and window, so rows left by other
// runs don't count.
let prisma: PrismaClient;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(() => {
  vi.stubEnv("RATE_LIMIT_SCALE", "");
  vi.stubEnv("VERCEL", "");
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const address = () => `198.51.${randomInt(256)}.${randomInt(256)}-${randomUUID()}`;
const from = (ip: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3100/api/x", {
    method: "POST",
    headers: { "x-forwarded-for": ip, ...headers },
  });
const now = () => Math.floor(Date.now() / 600_000) * 600_000 + 15_000;

describe("rateLimit", () => {
  it("allows the limit, then answers 429 with the seconds left in the window", async () => {
    const ip = address();
    const at = now();
    const call = (time = at) => rateLimit(prisma, from(ip), "lead", { now: () => time });
    for (let i = 0; i < RATE_LIMITS.lead.limit; i++) expect(await call()).toBeNull();
    const refused = await call();
    expect(refused?.status).toBe(429);
    expect(refused?.headers.get("retry-after")).toBe("585");
    expect(await refused?.json()).toEqual({ status: "rejected", error: "rate_limited" });
    // The next window starts again; another address and another route never counted.
    expect(await call(at + 600_000)).toBeNull();
    expect(await rateLimit(prisma, from(address()), "lead", { now: () => at })).toBeNull();
    expect(await rateLimit(prisma, from(ip), "console", { now: () => at })).toBeNull();
  });

  it("counts requests that arrive at once", async () => {
    const ip = address();
    const at = now();
    const answers = await Promise.all(
      Array.from({ length: 25 }, () => rateLimit(prisma, from(ip), "console", { now: () => at })),
    );
    expect(answers.filter((answer) => answer === null)).toHaveLength(RATE_LIMITS.console.limit);
  });

  it("stores a hash that differs by window, and never the address", async () => {
    const ip = address();
    const at = now();
    const route = "oauth";
    const before = await prisma.rateLimitWindow.findMany({ select: { clientHash: true } });
    await rateLimit(prisma, from(ip), route, { now: () => at });
    await rateLimit(prisma, from(ip), route, { now: () => at + 60_000 });
    const known = new Set(before.map((row) => row.clientHash));
    const added = (await prisma.rateLimitWindow.findMany({ where: { route } })).filter(
      (row) => !known.has(row.clientHash),
    );
    expect(added.length).toBeGreaterThanOrEqual(2);
    for (const row of added) expect(row.clientHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(added)).not.toContain(ip);
  });

  it("deletes windows older than a day when a new one opens", async () => {
    const old = { route: "test-retention", clientHash: randomUUID() };
    await prisma.rateLimitWindow.create({
      data: { ...old, windowStart: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });
    await rateLimit(prisma, from(address()), "collect");
    expect(await prisma.rateLimitWindow.count({ where: old })).toBe(0);
  });

  it("scales the limit off Vercel only", async () => {
    const ip = address();
    const at = now();
    const run = async (env: Record<string, string>) => {
      let last: Response | null = null;
      for (let i = 0; i <= RATE_LIMITS.console.limit; i++) {
        last = await rateLimit(prisma, from(ip), "console", { now: () => at, env });
      }
      return last;
    };
    expect(await run({ RATE_LIMIT_SCALE: "100", DATABASE_URL: "a" })).toBeNull();
    expect((await run({ RATE_LIMIT_SCALE: "100", DATABASE_URL: "b", VERCEL: "1" }))?.status).toBe(
      429,
    );
  });
});

describe("clientAddress", () => {
  const headers = new Headers({
    "x-real-ip": "192.0.2.1",
    "x-forwarded-for": "192.0.2.9, 10.0.0.1",
  });

  it("takes Vercel's header on Vercel, and the first forwarded one elsewhere", () => {
    expect(clientAddress(headers, true)).toBe("192.0.2.1");
    expect(clientAddress(headers, false)).toBe("192.0.2.9");
    expect(clientAddress(new Headers(), true)).toBe("unknown");
  });

  it.each([
    ["2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::ffff:192.0.2.7", "192.0.2.7"],
  ])("counts %s as %s", (raw, counted) => {
    expect(clientAddress(new Headers({ "x-forwarded-for": raw }), false)).toBe(counted);
  });
});

describe("the public routes", () => {
  const params = { params: Promise.resolve({ id: randomUUID() }) };
  it.each([
    ["collect", "collect", (r: Request) => collectRoute(r)],
    ["lead", "lead", (r: Request) => leadRoute(r)],
    ["console decision", "console", (r: Request) => decideRoute(r, params)],
    ["OAuth callback", "oauth", (r: Request) => callbackRoute(r)],
  ] as const)("%s answers 429 once over its limit", async (_name, route, call) => {
    vi.stubEnv("ADMIN_PASSCODE", "test-admin-passcode-00000000");
    vi.stubEnv("HUBSPOT_CLIENT_ID", "client-0001");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "client-secret-0001");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    vi.stubEnv("HUBSPOT_REDIRECT_URI", "http://localhost:3100/api/hubspot/oauth/callback");
    // A fixed clock, early in a window, so the count can't roll over mid-test.
    vi.useFakeTimers({ toFake: ["Date"], now: now() });
    const ip = address();
    // Bodies the handlers refuse, so the requests under the limit write nothing and call nothing.
    const send = () =>
      call(
        new Request("http://localhost:3100/api/x?error=denied", {
          method: "POST",
          headers: { "x-forwarded-for": ip, "content-type": "text/plain" },
          body: "x",
        }),
      );
    for (let i = 0; i < RATE_LIMITS[route].limit; i++) {
      expect((await send()).status).not.toBe(429);
    }
    const refused = await send();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

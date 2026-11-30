import { loadEnv } from "@repo/core";
import { createPgPool, createPrismaClient, type PgPool, type PrismaClient } from "@repo/db";
import { poolDb } from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deadLetterPage, deliveryDetail, requestHash } from "../lib/console/deliveries.ts";
import { DeadLetterView, DeliveryDetailView } from "../lib/console/views.tsx";
import { config, proxy } from "../proxy.ts";

// The read-only console pages (PLAN Phase 11.4): the passcode, and the reads against a real Postgres.
const passcode = "test-admin-passcode-00000000";
const basic = (password: string) => `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;

describe("the passcode in front of the console", () => {
  const call = (authorization?: string) =>
    proxy(
      new NextRequest("http://localhost:3100/console/dlq", {
        headers: authorization ? { authorization } : {},
      }),
    );

  it("asks for it, refuses a wrong one, and shows nothing when none is configured", () => {
    vi.stubEnv("ADMIN_PASSCODE", passcode);
    expect(call().status).toBe(401);
    expect(call().headers.get("www-authenticate")).toContain("Basic");
    expect(call(basic("wrong-passcode-000000000")).status).toBe(401);
    expect(call("Bearer x").status).toBe(401);
    expect(call(basic(passcode)).headers.get("x-middleware-next")).toBe("1");
    vi.stubEnv("ADMIN_PASSCODE", "");
    expect(call(basic("")).status).toBe(503);
    vi.unstubAllEnvs();
  });

  it("covers every console page", () => {
    expect(config.matcher).toEqual([
      "/console/approvals/:path*",
      "/console/dlq",
      "/console/deliveries/:path*",
      "/console/corrections/:path*",
    ]);
  });
});

describe("the pages' reads", () => {
  let prisma: PrismaClient;
  let pool: PgPool;
  let isolated: IsolatedSchema;
  let eventId: string;
  let leadId: string;

  beforeAll(async () => {
    const url = loadEnv(["database"]).DATABASE_URL;
    prisma = createPrismaClient(url);
    pool = createPgPool(url, { max: 1 });
    isolated = await createIsolatedSchema(url);
    const lead = await prisma.lead.create({
      data: {
        source: "hubspot_direct",
        email: "console.test@example.com",
        submittedAt: new Date("2026-11-28T10:00:00Z"),
        submittedTimeZone: "UTC",
        submittedAtLocal: "2026-11-28T10:00:00+00:00",
      },
    });
    leadId = lead.id;
    const event = await prisma.conversionEvent.create({
      data: {
        leadId,
        eventId: leadId.replaceAll("-", "").padEnd(64, "0"),
        action: "mql",
        tier: "secondary",
        recordedBy: "simulated_triage",
        eventTime: new Date("2026-11-29T10:00:00Z"),
        routingDecision: {},
        ruleVersion: "test",
        deliveryStatuses: {
          create: { destination: "meta", state: "rejected", reason: "HTTP 400, code 100" },
        },
        deliveryAttempts: {
          create: {
            destination: "meta",
            attemptNumber: 1,
            mode: "test_event",
            requestRedacted: { b: 2, a: [{ d: 1, c: 0 }] },
            response: { error: { code: 100 } },
            httpStatus: 400,
            status: "rejected",
            errorClass: "bad_data",
            startedAt: new Date("2026-11-29T10:01:00Z"),
            finishedAt: new Date("2026-11-29T10:01:01Z"),
          },
        },
      },
    });
    eventId = event.id;
    const boss = isolated.boss("sweeper");
    await boss.start();
    const [queue] = immediateRetries().filter((q) => q.name === "conversion-meta");
    await boss.createQueue(queue?.options.deadLetter as string);
    await boss.createQueue("conversion-meta", { ...queue?.options, retryLimit: 0 });
    await boss.send(
      "conversion-meta",
      { kind: "send", conversionEventId: eventId, email: "never.shown@example.com" },
      { singletonKey: "k1" },
    );
    const [job] = await boss.fetch("conversion-meta");
    await boss.fail("conversion-meta", job?.id as string, {
      name: "RetryableDeliveryError",
      message: "meta: no response",
      errorClass: "transient",
    });
    await boss.stop();
  });

  // The ledger is append-only, so the rows stay.
  afterAll(async () => {
    await isolated?.drop();
    await pool?.end();
    await prisma?.$disconnect();
  });

  it("lists a dead-lettered job with its class and a link, and none of its other data", async () => {
    const data = await deadLetterPage(prisma, poolDb(pool), { schema: isolated.schema });
    expect(data.dead).toMatchObject([
      { queue: "conversion-meta", errorClass: "transient", blocking: true, events: [eventId] },
    ]);
    const html = renderToStaticMarkup(createElement(DeadLetterView, data));
    expect(html).toContain(`/console/deliveries/${eventId}`);
    expect(html).toContain("pnpm ops redeliver");
    expect(html).not.toContain("never.shown");
    expect(html).not.toContain("<form");
  });

  it("shows one delivery's attempts, request hash, response and state", async () => {
    const event = await deliveryDetail(prisma, eventId);
    if (!event) throw new Error("no event");
    const html = renderToStaticMarkup(createElement(DeliveryDetailView, { event }));
    // The same hash whatever order the database returns the keys in.
    const hash = requestHash({ a: [{ c: 0, d: 1 }], b: 2 });
    expect(html).toContain(hash);
    expect(html).toContain("bad_data");
    expect(html).toContain("HTTP 400, code 100");
    expect(html).not.toContain("console.test@example.com");
    expect(html).not.toContain("<form");
    expect(await deliveryDetail(prisma, "not-an-id")).toBeNull();
  });
});

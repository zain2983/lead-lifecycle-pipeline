import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleCollect } from "../lib/capture/collect.ts";

// Real, migrated Postgres. Rows stay behind (consent records are append-only); every session is new.
let prisma: PrismaClient;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma?.$disconnect();
});

const granted = {
  consent_ad_storage: "granted",
  consent_analytics_storage: "granted",
  consent_ad_user_data: "granted",
  consent_ad_personalization: "granted",
  consent_gpc: "false",
  banner_version: "banner-1",
};
const denied = {
  consent_ad_storage: "denied",
  consent_analytics_storage: "denied",
  consent_ad_user_data: "denied",
  consent_ad_personalization: "denied",
};

async function collect(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await handleCollect(
    new Request("http://localhost:3100/api/collect", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "test-browser", ...headers },
      body: JSON.stringify({ site_key: "saas", ...body }),
    }),
    { prisma },
  );
  return {
    status: response.status,
    body: (await response.json()) as { session_id: string | null },
  };
}

const session = (id: string) => prisma.attributionSession.findUniqueOrThrow({ where: { id } });
const consents = (id: string) =>
  prisma.consentRecord.findMany({ where: { sessionId: id }, orderBy: { id: "asc" } });

describe("POST /api/collect", () => {
  it("opens a session with the click IDs exactly as sent, and a consent record", async () => {
    const { body } = await collect({
      ...granted,
      gclid: "Gc-AbC",
      fbclid: "IwAR0AbCdEf",
      landing_url: "http://localhost:3100/sites/saas?gclid=Gc-AbC&email=a%40example.com",
      referrer: "https://search.example.com/results?q=private",
    });
    const stored = await session(body.session_id as string);
    expect(stored).toMatchObject({
      gclid: "Gc-AbC",
      fbclid: "IwAR0AbCdEf",
      landingUrl: "http://localhost:3100/sites/saas?gclid=Gc-AbC",
      referrer: "https://search.example.com/results",
      userAgent: "test-browser",
    });
    expect(await consents(stored.id)).toMatchObject([{ adStorage: "granted", source: "banner" }]);
  });

  it("fills gaps and never overwrites", async () => {
    const first = await collect({ ...granted, gclid: "first" });
    const id = first.body.session_id as string;
    const second = await collect({ ...granted, session_id: id, gclid: "second", fbclid: "late" });
    expect(second.body.session_id).toBe(id);
    expect(await session(id)).toMatchObject({ gclid: "first", fbclid: "late" });
    // Unchanged consent adds no row.
    expect(await consents(id)).toHaveLength(1);
  });

  it("stores nothing without consent, and never adopts an unknown handle", async () => {
    expect((await collect({ ...denied, gclid: "x" })).body.session_id).toBeNull();
    const unknown = randomUUID();
    expect((await collect({ ...denied, session_id: unknown })).body.session_id).toBeNull();
    const made = await collect({ ...granted, session_id: unknown });
    expect(made.body.session_id).not.toBe(unknown);
  });

  it("keeps no ad identifier with analytics consent alone", async () => {
    const { body } = await collect({
      ...denied,
      consent_analytics_storage: "granted",
      gclid: "x",
      fbp: "fb.1.1.2",
      utm_source: "newsletter",
    });
    expect(await session(body.session_id as string)).toMatchObject({
      gclid: null,
      fbp: null,
      userAgent: null,
      landingUrl: null,
      utmSource: "newsletter",
    });
  });

  it("appends a withdrawal to an existing session", async () => {
    const id = (await collect(granted)).body.session_id as string;
    await collect({ ...denied, session_id: id });
    expect((await consents(id)).map((c) => c.adUserData)).toEqual(["granted", "denied"]);
  });

  it("applies a Sec-GPC header the page didn't report", async () => {
    const { body } = await collect(granted, { "sec-gpc": "1" });
    expect(await consents(body.session_id as string)).toMatchObject([
      { gpc: true, adPersonalization: "denied", source: "server_gpc" },
    ]);
  });

  it.each<[string, Record<string, unknown>, Record<string, string>]>([
    ["reported by the page", { consent_gpc: "true" }, {}],
    ["in the request header", {}, { "sec-gpc": "1" }],
  ])("keeps no ad identifier with GPC %s", async (_name, over, headers) => {
    const ids = { gclid: "Gc-AbC", fbclid: "IwAR0AbCdEf", fbc: "fb.1.1.x", fbp: "fb.1.1.2" };
    const { body } = await collect(
      {
        ...granted,
        ...over,
        ...ids,
        utm_source: "newsletter",
        landing_url: "http://localhost:3100/sites/saas?gclid=Gc-AbC",
      },
      headers,
    );
    expect(await session(body.session_id as string)).toMatchObject({
      gclid: null,
      fbclid: null,
      fbc: null,
      fbp: null,
      landingUrl: null,
      userAgent: null,
      utmSource: "newsletter",
    });
  });

  it("refuses an unknown site and a form post", async () => {
    expect((await collect({ ...granted, site_key: "clinic" })).status).toBe(400);
    const form = new Request("http://localhost:3100/api/collect", {
      method: "POST",
      body: new URLSearchParams({ site_key: "saas" }),
    });
    expect((await handleCollect(form, { prisma })).status).toBe(415);
  });
});

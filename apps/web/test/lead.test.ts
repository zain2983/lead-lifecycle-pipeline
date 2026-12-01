import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { HubSpotClient } from "@repo/crm-hubspot";
import { type FakeHubSpot, startFakeHubSpot } from "@repo/crm-hubspot/testing";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createConversionHandler } from "@repo/delivery";
import {
  CONVERSION_QUEUES,
  CONVERSION_RECORD_QUEUE,
  ensureQueues,
  HUBSPOT_UPSERT_QUEUE,
  type Job,
  type PgBoss,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureContactProperties } from "../../../packages/crm-hubspot/src/properties.ts";
import { verifierFromEnv } from "../lib/lead/deps.ts";
import { handleLead, isFictionalPhone, type LeadDeps } from "../lib/lead/submit.ts";
import { isDummySecret, SITEVERIFY_URL, turnstileVerifier } from "../lib/lead/turnstile.ts";

/**
 * `/api/lead` against a real Postgres, pg-boss in a throwaway schema and the fake HubSpot. Turnstile is a
 * stub here (the Playwright suite calls Cloudflare with its dummy keys). Rows stay behind: the ledger and
 * consent records are append-only.
 */
let prisma: PrismaClient;
let schema: IsolatedSchema;
let boss: PgBoss;
let hubspot: FakeHubSpot;
const portalId = BigInt(600_000_000_000 + randomInt(1_000_000_000));

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  schema = await createIsolatedSchema(loadEnv(["databaseDirect"]).DIRECT_URL);
  boss = schema.boss();
  await boss.start();
  await ensureQueues(boss);
});
afterAll(async () => {
  await schema?.drop();
  await prisma?.$disconnect();
});
beforeEach(async () => {
  hubspot = await startFakeHubSpot({ token: "synthetic-key" });
  await ensureContactProperties(
    new HubSpotClient({ token: "synthetic-key", baseUrl: hubspot.url }),
  );
});
afterEach(async () => {
  await hubspot.close();
});

const clientFor: NonNullable<NonNullable<LeadDeps["hubspot"]>["clientFor"]> = (_portal, signal) =>
  new HubSpotClient({
    token: "synthetic-key",
    baseUrl: hubspot.url,
    maxRetries: 0,
    fetch: (input, init) => fetch(input, { ...init, signal }),
  });

function form(over: Record<string, unknown> = {}) {
  return {
    site_key: "saas",
    form_id: "demo-request",
    event_id: randomUUID(),
    email: `form.${randomUUID().slice(0, 8)}@example.com`,
    first_name: "Sana",
    last_name: "Example",
    phone: "+1 201-555-0143",
    company: "Kestrel Freight",
    message: "We want to see lead routing.",
    "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX",
    gclid: "Synthetic-Gclid-AbC",
    fbclid: "Synthetic-FbclId",
    page_url: "http://localhost:3100/sites/saas?gclid=Synthetic-Gclid-AbC&private=1",
    consent_ad_storage: "granted",
    consent_analytics_storage: "granted",
    consent_ad_user_data: "granted",
    consent_ad_personalization: "granted",
    consent_gpc: "false",
    banner_version: "banner-1",
    ...over,
  };
}

async function submit(
  body: Record<string, unknown>,
  over: Partial<LeadDeps> = {},
  headers: Record<string, string> = {},
) {
  const response = await handleLead(
    new Request("http://localhost:3100/api/lead", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "test-browser", ...headers },
      body: JSON.stringify(body),
    }),
    {
      prisma,
      boss,
      verifyTurnstile: async () => ({ outcome: "passed" }),
      dailyCap: 100_000,
      hubspot: { portalId, clientFor },
      log: () => {},
      ...over,
    },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const leadOf = (eventId: unknown) =>
  prisma.lead.findUnique({
    where: { browserEventId: String(eventId) },
    include: { consentRecords: true, identifiers: true, conversionEvents: true },
  });

const upsertJobs = (leadId: string) => boss.findJobs(HUBSPOT_UPSERT_QUEUE, { data: { leadId } });

describe("POST /api/lead", () => {
  it("writes everything, upserts inline and leaves no upsert job", async () => {
    const body = form();
    const answer = await submit(body);
    expect(answer).toEqual({
      status: 201,
      body: {
        status: "recorded",
        event_id: body.event_id,
        meta_pixel_allowed: true,
        hubspot: "upserted",
      },
    });
    const lead = await leadOf(body.event_id);
    expect(lead).toMatchObject({
      source: "web_form",
      email: body.email,
      hubspotPortalId: portalId,
      hubspotTargetPortalId: portalId,
      submittedTimeZone: "Asia/Karachi",
      submission: {
        gclid: "Synthetic-Gclid-AbC",
        fbclid: "Synthetic-FbclId",
        pageUrl: "http://localhost:3100/sites/saas?gclid=Synthetic-Gclid-AbC",
      },
    });
    expect(lead?.submission).not.toHaveProperty("cf-turnstile-response");
    expect(lead?.consentRecords).toMatchObject([{ adUserData: "granted", source: "form" }]);
    expect(lead?.identifiers).toHaveLength(6);
    const event = lead?.conversionEvents[0];
    expect(event).toMatchObject({
      eventId: body.event_id,
      action: "lead",
      tier: "secondary",
      recordedBy: "website",
      ruleVersion: "routing-3",
      currency: "USD",
    });
    // One job fans the website lead out; the destinations' queues are the worker's to fill.
    const ofEvent = { data: { conversionEventId: event?.id } };
    expect(await boss.findJobs(CONVERSION_RECORD_QUEUE, ofEvent)).toMatchObject([
      { data: { kind: "fan_out", conversionEventId: event?.id } },
    ]);
    for (const queue of CONVERSION_QUEUES) {
      expect(await boss.findJobs(queue, ofEvent)).toEqual([]);
    }
    expect(await upsertJobs(lead?.id ?? "")).toEqual([]);
    expect(hubspot.snapshot().contacts.map((c) => c.properties.email)).toContain(body.email);
  });

  it("delivers the website lead job to a ledger state without any platform credentials", async () => {
    const body = form({ consent_ad_user_data: "denied" });
    await submit(body, { hubspot: undefined });
    const event = (await leadOf(body.event_id))?.conversionEvents[0];
    const handler = createConversionHandler("meta", {
      prisma,
      clientFor: () => {
        throw new Error("no contact to read");
      },
      mappingFor: () => ({ salesSimulatorSourceIds: [], showedStageId: null }),
      schedule: async () => {},
      log: () => {},
    });
    const result = await handler({
      id: "job",
      data: { kind: "send", conversionEventId: event?.id },
    } as unknown as Job<unknown>);
    expect(result).toMatchObject({ state: "not_sent_policy", reason: "consent_denied" });
  });

  it("falls back to the queue when HubSpot errors, with the lead stored", async () => {
    hubspot.failNext({ path: /batch\/upsert/ }, { status: 500, body: { status: "error" } });
    const body = form();
    const answer = await submit(body);
    expect(answer.body).toMatchObject({ status: "recorded", hubspot: "queued" });
    const lead = await leadOf(body.event_id);
    expect(lead?.hubspotContactId).toBeNull();
    const jobs = await upsertJobs(lead?.id ?? "");
    expect(jobs).toMatchObject([{ data: { leadId: lead?.id, portalId: portalId.toString() } }]);
    expect(jobs[0]?.state).toBe("created");
  });

  it("gives up on a silent HubSpot after the timeout and queues it", async () => {
    hubspot.failNext({ path: /batch\/read/ }, "hang");
    const body = form();
    const started = Date.now();
    const answer = await submit(body, { inlineTimeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(answer.body).toMatchObject({ hubspot: "queued" });
    expect(await upsertJobs((await leadOf(body.event_id))?.id ?? "")).toHaveLength(1);
  });

  it("sends nothing to HubSpot without a form portal", async () => {
    const body = form();
    expect((await submit(body, { hubspot: undefined })).body.hubspot).toBe("not_configured");
    expect(hubspot.requests.filter((r) => r.path.includes("batch"))).toEqual([]);
  });

  it("records one lead for one event ID", async () => {
    const body = form();
    await submit(body);
    const again = await submit(body);
    expect(again).toMatchObject({
      status: 200,
      body: { status: "already_recorded", meta_pixel_allowed: true },
    });
    expect(await prisma.lead.count({ where: { email: body.email } })).toBe(1);
    const concurrent = form();
    const both = await Promise.all([submit(concurrent), submit(concurrent)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
  });

  it("stores a repeat submission and withholds its conversion from the platforms (R10)", async () => {
    const first = form();
    await submit(first, { hubspot: undefined });
    const again = form({ email: String(first.email).toUpperCase() });
    const answer = await submit(again, { hubspot: undefined });
    expect(answer).toMatchObject({
      status: 201,
      body: { status: "recorded", meta_pixel_allowed: false },
    });
    const event = (await leadOf(again.event_id))?.conversionEvents[0];
    expect(event?.routingDecision).toMatchObject({
      google: { outcome: "withhold", reason: "repeat_submission", ruleVersion: "routing-3" },
      meta: { outcome: "withhold", reason: "repeat_submission" },
    });
    const send = async (destination: "google" | "meta", conversionEventId?: string) =>
      createConversionHandler(destination, {
        prisma,
        clientFor: () => {
          throw new Error("no contact to read");
        },
        mappingFor: () => ({ salesSimulatorSourceIds: [], showedStageId: null }),
        schedule: async () => {},
        log: () => {},
      })({ id: "job", data: { kind: "send", conversionEventId } } as unknown as Job<unknown>);
    // Whichever job runs first, only the first submission can be sent.
    expect(await send("meta", event?.id)).toMatchObject({
      state: "not_sent_policy",
      reason: "repeat_submission",
    });
    const original = (await leadOf(first.event_id))?.conversionEvents[0];
    expect(await send("meta", original?.id)).toMatchObject({
      state: "pending",
      reason: "waiting_for_credentials",
    });
  });

  it("fills the session's gaps without overwriting it", async () => {
    const site = await prisma.site.findUniqueOrThrow({ where: { key: "saas" } });
    const session = await prisma.attributionSession.create({
      data: { siteId: site.id, firstSeenAt: new Date(), lastSeenAt: new Date(), gclid: "first" },
    });
    await submit(form({ session_id: session.id }));
    expect(
      await prisma.attributionSession.findUniqueOrThrow({ where: { id: session.id } }),
    ).toMatchObject({ gclid: "first", fbclid: "Synthetic-FbclId", userAgent: "test-browser" });
  });

  it("never blocks a lead on an unknown session handle", async () => {
    const body = form({ session_id: randomUUID() });
    expect((await submit(body)).status).toBe(201);
  });

  it("records GPC from the header, and withholds Meta", async () => {
    const body = form();
    const answer = await submit(body, {}, { "sec-gpc": "1" });
    expect(answer.body.meta_pixel_allowed).toBe(false);
    const lead = await leadOf(body.event_id);
    expect(lead?.consentRecords).toMatchObject([
      { gpc: true, adPersonalization: "denied", source: "server_gpc" },
    ]);
    expect(lead?.conversionEvents[0]?.routingDecision).toMatchObject({
      meta: { outcome: "withhold", reason: "gpc_no_location" },
    });
  });

  it("keeps a sensitive site's free text out, and never allows its Pixel", async () => {
    const body = form({ site_key: "rehab" });
    const answer = await submit(body);
    expect(answer.body.meta_pixel_allowed).toBe(false);
    const lead = await leadOf(body.event_id);
    expect(lead).toMatchObject({ message: null, companyName: null });
    expect(lead?.submission).not.toHaveProperty("message");
    const contact = hubspot.snapshot().contacts.find((c) => c.properties.email === body.email);
    expect(contact?.properties).not.toHaveProperty("message");
  });

  it("refuses real-looking addresses and phone numbers before storing anything", async () => {
    for (const [over, error] of [
      [{ email: "someone@gmail.com" }, "email_not_reserved"],
      [{ email: "someone@company.test" }, "email_not_reserved"],
      [{ phone: "+1 212-867-5309" }, "phone_not_reserved"],
    ] as const) {
      const body = form(over);
      expect(await submit(body)).toMatchObject({ status: 422, body: { error } });
      expect(await leadOf(body.event_id)).toBeNull();
    }
    expect(isFictionalPhone("+1 (201) 555-0199")).toBe(true);
    expect(isFictionalPhone("+1 201-555-0200")).toBe(false);
  });

  it("names the invalid fields", async () => {
    expect(await submit(form({ event_id: "nope", first_name: "" }))).toMatchObject({
      status: 400,
      body: { fields: ["event_id", "first_name"] },
    });
  });

  it("shows Turnstile's own error codes, and calls no answer unknown", async () => {
    const failed = form();
    expect(
      await submit(failed, {
        verifyTurnstile: async () => ({ outcome: "failed", errorCodes: ["timeout-or-duplicate"] }),
      }),
    ).toMatchObject({ status: 403, body: { error_codes: ["timeout-or-duplicate"] } });
    expect(
      await submit(form(), {
        verifyTurnstile: async () => ({ outcome: "unknown", reason: "TimeoutError" }),
      }),
    ).toMatchObject({ status: 503, body: { status: "unknown" } });
    expect(await leadOf(failed.event_id)).toBeNull();
  });

  it("shows a recorded run once the day's cap is reached, storing nothing", async () => {
    const dayStart = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    const today = await prisma.lead.count({
      where: { source: "web_form", createdAt: { gte: dayStart } },
    });
    const body = form();
    const answer = await submit(body, { dailyCap: 0 });
    expect(answer).toMatchObject({ status: 200, body: { status: "daily_cap" } });
    expect(answer.body.recorded_run).toBeDefined();
    expect(await leadOf(body.event_id)).toBeNull();
    expect(today).toBeGreaterThan(0);
  });
});

describe("Turnstile", () => {
  const answering = (body: unknown) => (async () => Response.json(body)) as typeof fetch;

  it("maps siteverify's answers", async () => {
    const seen: { url: string; body: string }[] = [];
    const verify = turnstileVerifier("secret-value", {
      fetch: (async (url, init) => {
        seen.push({ url: String(url), body: String(init?.body) });
        return Response.json({ success: true });
      }) as typeof fetch,
    });
    expect(await verify("token")).toEqual({ outcome: "passed" });
    expect(seen).toEqual([{ url: SITEVERIFY_URL, body: "secret=secret-value&response=token" }]);
    expect(
      await turnstileVerifier("s", {
        fetch: answering({ success: false, "error-codes": ["invalid-input-response"] }),
      })("t"),
    ).toEqual({ outcome: "failed", errorCodes: ["invalid-input-response"] });
    expect((await turnstileVerifier("s", { fetch: answering({}) })("t")).outcome).toBe("unknown");
  });

  it("refuses a dummy secret on Vercel production, and no secret anywhere", () => {
    const dummy = "1x0000000000000000000000000000000AA";
    expect(isDummySecret(dummy)).toBe(true);
    const env = { TURNSTILE_SECRET_KEY: dummy } as Parameters<typeof verifierFromEnv>[0];
    expect(verifierFromEnv(env, "production")).toBeNull();
    expect(verifierFromEnv(env, "preview")).not.toBeNull();
    expect(verifierFromEnv({} as Parameters<typeof verifierFromEnv>[0], undefined)).toBeNull();
  });
});

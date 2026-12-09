import { randomInt, randomUUID } from "node:crypto";
import { encodeEmbedValue } from "@repo/capture";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { classify, loadFacts } from "@repo/reconciliation";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as collectRoute } from "../app/api/collect/route.ts";
import { POST as leadRoute } from "../app/api/lead/route.ts";
import { POST } from "../app/api/webhooks/typeform/route.ts";
import { RATE_LIMITS } from "../lib/rate-limit.ts";
import { signTypeform } from "../lib/typeform/signature.ts";
import { MAX_BODY_BYTES } from "../lib/typeform/webhook.ts";
import { type FixtureResponse, typeformDelivery } from "./typeform-fixture.ts";

// The route module against the real Postgres and queue, signed with a secret made here. No Typeform account
// exists: the deliveries are fixtures in the documented shape.
const secret = `typeform-test-${randomUUID()}`;
const SAAS = "FixtureSaas";
const REHAB = "FixtureRehab";
const forms = { [SAAS]: { site: "saas" }, [REHAB]: { site: "rehab" } };
const portalId = String(600_000_000_000 + randomInt(1_000_000_000));

let prisma: PrismaClient;
let logged: string[];

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(() => {
  logged = [];
  vi.stubEnv("TYPEFORM_WEBHOOK_SECRET", secret);
  vi.stubEnv("TYPEFORM_FORMS", JSON.stringify(forms));
  vi.stubEnv("LEAD_DAILY_CAP", "10000");
  vi.stubEnv("HUBSPOT_FORM_PORTAL_ID", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("RATE_LIMIT_SCALE", "");
  vi.stubEnv("VERCEL", "");
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line) => void logged.push(String(line)));
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const address = () => `203.0.${randomInt(256)}.${randomInt(256)}-${randomUUID()}`;

function post(rawBody: string, options: { signature?: string | null; ip?: string } = {}) {
  const signature =
    options.signature === undefined ? signTypeform(rawBody, secret) : options.signature;
  return POST(
    new Request("http://localhost:3100/api/webhooks/typeform", {
      method: "POST",
      body: rawBody,
      headers: {
        "content-type": "application/json",
        "user-agent": "Typeform Webhooks",
        "x-forwarded-for": options.ip ?? address(),
        ...(signature === null ? {} : { "typeform-signature": signature }),
      },
    }),
  );
}

async function send(delivery: unknown, options?: Parameters<typeof post>[1]) {
  const response = await post(JSON.stringify(delivery), options);
  return { status: response.status, body: await response.json() };
}

const delivery = (over: Partial<FixtureResponse> = {}) =>
  typeformDelivery({ formId: SAAS, ...over });

/** The hidden fields as the capture library writes them for a visitor who accepted everything. */
function hidden(over: Record<string, string> = {}) {
  return {
    gclid: "Synthetic-Gclid-AbC",
    fbclid: "Synthetic-FbclId",
    utm_campaign: encodeEmbedValue("spring, 50% off"),
    page_url: "http://localhost:3100/sites/saas?gclid=Synthetic-Gclid-AbC&private=1",
    consent_ad_storage: "granted",
    consent_analytics_storage: "granted",
    consent_ad_user_data: "granted",
    consent_ad_personalization: "granted",
    consent_gpc: "false",
    banner_version: "banner-1",
    event_id: randomUUID(),
    ...over,
  };
}

const leadByToken = async (token: string) => {
  const row = await prisma.typeformResponse.findFirst({
    where: { token },
    include: {
      lead: { include: { consentRecords: true, identifiers: true, conversionEvents: true } },
    },
  });
  return row && { ...row.lead, response: row };
};
const tokenOf = (d: ReturnType<typeof delivery>) => d.form_response.token;
const jobs = (leadId: string) =>
  prisma.$queryRaw<{ name: string; delayed: boolean }[]>`
    SELECT name, start_after > now() + interval '5 seconds' AS delayed FROM pgboss.job
     WHERE data->>'leadId' = ${leadId}`;
const decisions = (lead: { conversionEvents: { routingDecision: unknown }[] }) => {
  const stored = lead.conversionEvents[0]?.routingDecision as Record<
    string,
    { outcome: string; reason?: string }
  >;
  return {
    google: stored.google?.reason ?? stored.google?.outcome,
    meta: stored.meta?.reason ?? stored.meta?.outcome,
  };
};

/** A visit opened through `/api/collect` with everything granted, or a later change of its consent. */
async function visit(over: Record<string, string> = {}) {
  const { event_id: _, ...fields } = hidden();
  const response = await collectRoute(
    new Request("http://localhost:3100/api/collect", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "visitor-browser",
        "x-forwarded-for": address(),
      },
      body: JSON.stringify({ ...fields, utm_campaign: "spring", site_key: "saas", ...over }),
    }),
  );
  const { session_id: id } = (await response.json()) as { session_id: string };
  // The visit began before the form: Typeform's times are to the second.
  if (!over.session_id) {
    const earlier = new Date(Date.now() - 600_000);
    await prisma.attributionSession.update({ where: { id }, data: { firstSeenAt: earlier } });
  }
  return id;
}

describe("POST /api/webhooks/typeform", () => {
  it("is closed until a secret and a form map are set", async () => {
    for (const [name, value] of [
      ["TYPEFORM_WEBHOOK_SECRET", ""],
      ["TYPEFORM_WEBHOOK_SECRET", "short"],
      ["TYPEFORM_FORMS", ""],
      ["TYPEFORM_FORMS", "not json"],
      ["TYPEFORM_FORMS", "{}"],
      ["TYPEFORM_FORMS", JSON.stringify({ [SAAS]: { site: "not-a-site" } })],
      ["TYPEFORM_FORMS", JSON.stringify({ [SAAS]: { site: "saas", fields: { colour: "x" } } })],
    ] as const) {
      vi.stubEnv(name, value);
      const d = delivery();
      expect((await send(d)).status, `${name}=${value}`).toBe(503);
      expect(await leadByToken(tokenOf(d))).toBeNull();
      vi.stubEnv("TYPEFORM_WEBHOOK_SECRET", secret);
      vi.stubEnv("TYPEFORM_FORMS", JSON.stringify(forms));
    }
  });

  it("verifies the signature over the raw bytes before parsing", async () => {
    const d = delivery();
    const raw = JSON.stringify(d);
    for (const options of [
      { signature: null },
      { signature: signTypeform(raw, `${secret}x`) },
      { signature: signTypeform(`${raw} `, secret) },
      { signature: signTypeform(raw, secret).slice("sha256=".length) },
    ]) {
      const response = await post(raw, options);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: "invalid_signature" });
    }
    // Unreadable and unsigned is a signature failure, not a parse error.
    expect((await post("{", { signature: null })).status).toBe(401);
    expect((await post("{")).status).toBe(400);
    expect((await post("x".repeat(MAX_BODY_BYTES + 1))).status).toBe(413);
    expect(await leadByToken(tokenOf(d))).toBeNull();
  });

  it("writes the lead, consent, identifiers, session gaps, conversion and upsert job once", async () => {
    vi.stubEnv("HUBSPOT_FORM_PORTAL_ID", portalId);
    const sessionId = await visit({ fbclid: "", gclid: "" });
    const fields = hidden({ session_id: sessionId });
    const d = delivery({ hidden: fields, phone: "+1 201-555-0143", company: "Kestrel Freight" });
    expect(await send(d)).toEqual({
      status: 200,
      body: { ok: true, outcome: "recorded", hubspot: "queued" },
    });
    expect(await send(d)).toEqual({ status: 200, body: { ok: true, outcome: "already_recorded" } });

    expect(await prisma.typeformResponse.count({ where: { token: tokenOf(d) } })).toBe(1);
    const lead = await leadByToken(tokenOf(d));
    expect(lead).toMatchObject({
      source: "web_form",
      browserEventId: fields.event_id,
      sessionId,
      firstName: "Sana",
      phone: "+1 201-555-0143",
      companyName: "Kestrel Freight",
      hubspotTargetPortalId: BigInt(portalId),
      submittedAt: new Date(d.form_response.submitted_at),
      submission: {
        form_provider: "typeform",
        form_id: SAAS,
        event_id_source: "browser",
        consent_question: "unanswered",
        gclid: "Synthetic-Gclid-AbC",
        utm_campaign: "spring, 50% off",
        pageUrl: "http://localhost:3100/sites/saas?gclid=Synthetic-Gclid-AbC",
      },
    });
    expect(lead?.consentRecords).toMatchObject([
      {
        source: "form",
        adStorage: "granted",
        adUserData: "granted",
        bannerVersion: "banner-1",
        recordedAt: new Date(d.form_response.landed_at),
      },
    ]);
    expect(lead?.identifiers.length).toBeGreaterThan(0);
    expect(lead?.conversionEvents).toMatchObject([
      { action: "lead", recordedBy: "website", eventId: fields.event_id },
    ]);
    expect(decisions(lead as NonNullable<typeof lead>)).toEqual({
      google: "click_too_recent",
      meta: "send",
    });
    expect(await jobs(lead?.id ?? "")).toEqual([{ name: "hubspot-upsert", delayed: false }]);
    const session = await prisma.attributionSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session).toMatchObject({
      gclid: "Synthetic-Gclid-AbC",
      // The visit's own browser; Typeform's user agent is never stored as the visitor's.
      userAgent: "visitor-browser",
    });
    // The URL's extra parameter reaches neither the lead nor the stored response.
    expect(JSON.stringify([lead?.submission, lead?.response.payload])).not.toContain("private");
    expect(lead?.response.payload).toMatchObject({
      form_response: { token: tokenOf(d), definition: { id: SAAS } },
    });
  });

  it("writes what /api/lead writes for the same visitor", async () => {
    const { event_id: eventId, utm_campaign: _, ...capture } = hidden();
    const email = `same.${randomUUID().slice(0, 8)}@example.com`;
    const turnstile = vi.fn(async () => Response.json({ success: true }));
    vi.stubGlobal("fetch", turnstile);
    const webId = randomUUID();
    const response = await leadRoute(
      new Request("http://localhost:3100/api/lead", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": address() },
        body: JSON.stringify({
          ...capture,
          event_id: webId,
          site_key: "saas",
          form_id: "contact",
          email,
          first_name: "Sana",
          last_name: "Example",
          "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX",
        }),
      }),
    );
    vi.unstubAllGlobals();
    expect(response.status).toBe(201);
    // Later than the web lead: Typeform's times lose the milliseconds, and the server clamps to now.
    const d = delivery({
      email,
      hidden: { ...capture, event_id: eventId },
      submittedAt: new Date(Date.now() + 2_000),
    });
    await send(d);
    const web = await prisma.lead.findUniqueOrThrow({
      where: { browserEventId: webId },
      include: { consentRecords: true, identifiers: true, conversionEvents: true },
    });
    const typeform = await leadByToken(tokenOf(d));
    const shape = (lead: typeof web) => ({
      source: lead.source,
      siteId: lead.siteId,
      email: lead.email,
      firstName: lead.firstName,
      lastName: lead.lastName,
      consent: lead.consentRecords.map(({ id, leadId, recordedAt, createdAt, ...rest }) => rest),
      identifiers: lead.identifiers.map((i) => [i.type, i.normalizedFor, i.sha256]).sort(),
      conversion: lead.conversionEvents.map((e) => [e.action, e.tier, e.recordedBy, e.currency]),
    });
    expect(shape(typeform as unknown as typeof web)).toEqual(shape(web));
    // The same person's second website lead: stored, and withheld as a repeat (ADR 0005, R10).
    expect(decisions(typeform as unknown as typeof web).meta).toBe("repeat_submission");
  });

  it("makes its own event ID when the page's is missing, unreadable or already used", async () => {
    const eventId = randomUUID();
    const first = delivery({ hidden: hidden({ event_id: eventId }) });
    const second = delivery({ hidden: hidden({ event_id: eventId }) });
    const bare = delivery();
    const junk = delivery({ hidden: { event_id: "not-a-uuid" } });
    for (const d of [first, second, bare, junk]) expect((await send(d)).status).toBe(200);
    expect((await leadByToken(tokenOf(first)))?.browserEventId).toBe(eventId);
    for (const d of [second, bare, junk]) {
      const lead = await leadByToken(tokenOf(d));
      expect(lead?.browserEventId).not.toBe(eventId);
      expect(lead?.submission).toMatchObject({ event_id_source: "server" });
    }
    expect((await leadByToken(tokenOf(bare)))?.consentRecords).toMatchObject([
      { adStorage: "unspecified", adUserData: "unspecified" },
    ]);
  });

  it("stores one lead when two copies arrive at once", async () => {
    const d = delivery({ hidden: hidden() });
    const answers = await Promise.all([send(d), send(d), send(d)]);
    expect(answers.map((a) => a.body.outcome).sort()).toEqual([
      "already_recorded",
      "already_recorded",
      "recorded",
    ]);
    expect(
      await prisma.lead.count({ where: { email: (await leadByToken(tokenOf(d)))?.email } }),
    ).toBe(1);
  });

  it.each<[string, Partial<FixtureResponse>, Record<string, string>, string[], string]>([
    ["banner yes, form no", { consent: false }, {}, ["denied", "denied"], "click_ids_not_kept"],
    [
      "banner no, form yes",
      { consent: true },
      { consent_ad_storage: "denied", consent_ad_user_data: "denied" },
      ["denied", "denied"],
      "click_ids_not_kept",
    ],
    [
      "banner unanswered, form yes",
      { consent: true },
      { consent_ad_storage: "", consent_ad_user_data: "", consent_ad_personalization: "" },
      ["unspecified", "unspecified"],
      "no_click_id",
    ],
    ["banner yes, form yes", { consent: true }, {}, ["granted", "granted"], "send"],
    [
      "banner yes with GPC",
      { consent: true },
      { consent_gpc: "true" },
      ["granted", "granted"],
      "click_ids_not_kept",
    ],
  ])("consent: %s", async (_name, over, banner, [adStorage, adUserData], meta) => {
    const d = delivery({ ...over, hidden: hidden(banner) });
    await send(d);
    const lead = await leadByToken(tokenOf(d));
    expect(lead?.consentRecords).toMatchObject([{ adStorage, adUserData }]);
    expect(decisions(lead as NonNullable<typeof lead>).meta).toBe(meta);
    const stored = await prisma.typeformResponse.findFirstOrThrow({ where: { leadId: lead?.id } });
    const kept = JSON.stringify([lead?.submission, stored.payload]);
    if (adStorage === "granted" && banner.consent_gpc !== "true")
      expect(kept).toContain("Synthetic-Gclid-AbC");
    else {
      expect(kept).not.toMatch(/Synthetic-(Gclid|Fbcl)/i);
      expect(lead?.submission).toMatchObject({ pageUrl: "http://localhost:3100/sites/saas" });
    }
  });

  it("restricts consent when the configured question is missing or isn't yes or no", async () => {
    vi.stubEnv(
      "TYPEFORM_FORMS",
      JSON.stringify({ [SAAS]: { site: "saas", fields: { consent: "no_such_field" } } }),
    );
    const missing = delivery({ hidden: hidden() });
    await send(missing);
    vi.stubEnv("TYPEFORM_FORMS", JSON.stringify(forms));
    const odd = delivery({ hidden: hidden() });
    odd.form_response.answers.push({
      type: "text",
      text: "maybe",
      field: { id: "c", type: "short_text", ref: "llp_consent" },
    });
    await send(odd);
    for (const d of [missing, odd]) {
      const lead = await leadByToken(tokenOf(d));
      expect(lead?.submission).toMatchObject({ consent_question: "unreadable" });
      expect(lead?.consentRecords).toMatchObject([{ adUserData: "denied" }]);
    }
  });

  it("lets a banner withdrawal made while the form was open win", async () => {
    const sessionId = await visit();
    const submittedAt = new Date();
    const d = delivery({
      hidden: hidden({ session_id: sessionId }),
      landedAt: new Date(submittedAt.getTime() - 120_000),
      submittedAt,
    });
    await visit({
      session_id: sessionId,
      consent_ad_storage: "denied",
      consent_analytics_storage: "denied",
      consent_ad_user_data: "denied",
      consent_ad_personalization: "denied",
    });
    await send(d);
    const lead = await leadByToken(tokenOf(d));
    expect(decisions(lead as NonNullable<typeof lead>)).toEqual({
      google: "consent_denied",
      meta: "consent_denied",
    });
    // The click IDs the page loaded with are not kept; the visit's earlier ones stay until retention.
    expect(JSON.stringify(lead?.submission)).not.toMatch(/Synthetic-(Gclid|Fbcl)/i);
  });

  it("reads fields by configured ID, and email and phone by type", async () => {
    vi.stubEnv(
      "TYPEFORM_FORMS",
      JSON.stringify({ [SAAS]: { site: "saas", fields: { first_name: "Xy12" } } }),
    );
    const d = delivery({ phone: "+1 201-555-0150" });
    for (const answer of d.form_response.answers as { field: { id: string; ref: string } }[]) {
      const first = answer.field.ref === "llp_first_name";
      // As a form built in the admin panel: refs nobody chose.
      answer.field.ref = randomUUID();
      if (first) answer.field.id = "Xy12";
    }
    await send(d);
    expect(await leadByToken(tokenOf(d))).toMatchObject({
      firstName: "Sana",
      lastName: null,
      phone: "+1 201-555-0150",
    });
  });

  it("keeps no free text for a sensitive site", async () => {
    const d = typeformDelivery({
      formId: REHAB,
      company: "Synthetic Co",
      message: "synthetic health words",
      hidden: hidden({ extra: "synthetic health words" }),
    });
    d.form_response.answers.push({
      type: "choice",
      choice: { label: "synthetic health words" },
      field: { id: "q", type: "multiple_choice", ref: "other" },
    });
    expect((await send(d)).body.outcome).toBe("recorded");
    const lead = await leadByToken(tokenOf(d));
    expect(lead).toMatchObject({ companyName: null, message: null, firstName: "Sana" });
    expect(JSON.stringify([lead?.submission, lead?.response.payload])).not.toMatch(
      /health words|Synthetic Co/,
    );
  });

  it.each<[string, Partial<FixtureResponse>]>([
    ["email_not_reserved", { email: "someone@gmail.com" }],
    ["email_not_reserved", { email: "someone@site.test" }],
    ["email_not_reserved", { message: "write to other.person@gmail.com please" }],
    ["email_not_reserved", { hidden: { utm_term: "other.person@gmail.com" } }],
    ["phone_not_reserved", { phone: "+12015551234" }],
    ["no_email", { email: "" }],
  ])("acknowledges and drops %s", async (reason, over) => {
    const d = delivery(over);
    expect(await send(d)).toEqual({ status: 200, body: { ok: true, ignored: reason } });
    expect(await leadByToken(tokenOf(d))).toBeNull();
  });

  it("drops another form's and a partial response", async () => {
    const other = typeformDelivery({ formId: "SomeoneElses" });
    expect((await send(other)).body).toEqual({ ok: true, ignored: "other_form" });
    const prototype = typeformDelivery({ formId: "constructor" });
    expect((await send(prototype)).body).toEqual({ ok: true, ignored: "other_form" });
    const partial = { ...delivery(), event_type: "form_response_partial" };
    expect((await send(partial)).body).toEqual({ ok: true, ignored: "event_type" });
    const { token: _, ...bare } = delivery().form_response;
    expect(await send({ ...delivery(), form_response: bare })).toMatchObject({
      status: 400,
      body: { error: "unreadable", issues: ["form_response.token (invalid_type)"] },
    });
  });

  it("answers 429 over the daily cap and stores nothing, so a retry can still record it", async () => {
    vi.stubEnv("LEAD_DAILY_CAP", "0");
    const d = delivery({ hidden: hidden() });
    const response = await post(JSON.stringify(d));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("180");
    expect(await response.json()).toEqual({ ok: false, error: "daily_cap" });
    expect(await leadByToken(tokenOf(d))).toBeNull();
    vi.stubEnv("LEAD_DAILY_CAP", "10000");
    expect((await send(d)).body.outcome).toBe("recorded");
  });

  it("loses the stored response with the lead's personal data, and refills nothing", async () => {
    const d = delivery({ hidden: hidden() });
    await send(d);
    const lead = await leadByToken(tokenOf(d));
    await prisma.$executeRaw`
      UPDATE lead SET email = NULL, first_name = NULL, last_name = NULL, submission = NULL,
        pii_purged_at = now() WHERE id = ${lead?.id}::uuid`;
    expect((await send(d)).body.outcome).toBe("already_recorded");
    expect(await leadByToken(tokenOf(d))).toMatchObject({
      email: null,
      identifiers: [],
      response: { payload: null },
    });
  });

  it("logs no name, address, phone or click ID", async () => {
    const fields = { email: "log.check@example.com", firstName: "Logname", phone: "+12015550133" };
    await send(delivery({ ...fields, hidden: hidden() }));
    await send(delivery({ ...fields, email: "log.check@gmail.com" }));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toMatch(/log\.check|Logname|5550133|Synthetic-Gclid/);
  });

  it("limits refused deliveries per address, and never counts signed ones", async () => {
    const ip = address();
    const { limit } = RATE_LIMITS.typeform;
    // Mid-window, so the loop can't straddle two.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.floor(Date.now() / 60_000) * 60_000 + 5_000);
    for (let i = 0; i < 5; i++) expect((await send(delivery(), { ip })).status).toBe(200);
    const forged = delivery();
    const answers = await Promise.all(
      Array.from({ length: limit }, () => send(forged, { ip, signature: null })),
    );
    expect(answers.every((a) => a.status === 401)).toBe(true);
    expect((await send(forged, { ip, signature: null })).status).toBe(429);
    expect((await send(delivery())).status).toBe(200);
  });

  it("is counted by the reconciliation like a web-form lead", async () => {
    vi.stubEnv("HUBSPOT_FORM_PORTAL_ID", portalId);
    const d = delivery({ hidden: hidden() });
    await send(d);
    const lead = await leadByToken(tokenOf(d));
    const day = (lead?.submittedAt ?? new Date()).toISOString().slice(0, 10);
    const facts = await loadFacts(prisma, {
      from: day,
      to: day,
      scope: { siteIds: [lead?.siteId ?? ""], portalIds: [BigInt(portalId)] },
    });
    const result = classify(facts, { timeZone: "UTC", now: new Date() });
    const ids = new Set([lead?.id, lead?.conversionEvents[0]?.id]);
    const placed = result.placements.filter((p) => ids.has(p.recordId));
    // Its upsert job waits: pending with a cause, and nothing of it unexplained.
    expect(placed.map((p) => [p.hop, p.reason])).toEqual(
      expect.arrayContaining([["leads", "contact_upsert_pending"]]),
    );
    expect(placed.filter((p) => p.hop === "conversion_events").length).toBeGreaterThan(0);
    expect(result.unexplained.filter((u) => ids.has(u.recordId))).toEqual([]);
  });
});

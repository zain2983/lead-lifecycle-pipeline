import { createHash, randomUUID } from "node:crypto";
import { buildApplyRequest } from "@repo/dest-microsoft-ads";
import type { Job } from "@repo/queue";
import { demoLeads, evalFixtures } from "@repo/synthetic";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sendRuleProblems } from "../../microsoft-ads/src/payload.ts";
import { storeIdentifiers } from "../src/events.ts";
import { createConversionHandler } from "../src/handlers.ts";
import { redeliver } from "../src/redeliver.ts";
import { NOW, startWorld, type World } from "./helpers.ts";

/** Microsoft and TikTok through the same ledger and rules (ADR 0016), against in-process fakes. */
const HOUR = 3_600_000;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
/** Words nothing sent for a sensitive site may hold. */
const HEALTH = /rehab|recovery|harborlight|admit|verified|qualified|treatment|patient/i;

let world: World;
beforeAll(async () => {
  world = await startWorld({ moreDestinations: true });
});
afterAll(() => world.close());
beforeEach(() => {
  world.clock.now = new Date(NOW);
});
afterEach(() => {
  world.scheduled.length = 0;
});

/** Each contact is another synthetic record: one email address per contact. */
let seed = 100;

async function contactChange(
  vertical: "b2b_saas" | "rehab",
  properties: Record<string, string> = {},
) {
  const contact = world.seededContact(
    (l) => l.vertical === vertical,
    {
      click_msclkid: `synthetic-msclkid-${randomUUID()}`,
      click_ttclid: `synthetic-ttclid-${randomUUID()}`,
      ...properties,
    },
    ++seed,
  );
  return { contact, job: await world.change({ objectId: contact.id }) };
}

async function site(sensitive: boolean, routingConfig: object = {}) {
  const key = `more-${randomUUID().slice(0, 8)}`;
  return world.prisma.site.create({
    data: {
      key,
      name: key,
      domain: `${key}.example.com`,
      vertical: sensitive ? "rehab" : "b2b_saas",
      timeZone: "UTC",
      sensitive,
      routingConfig,
    },
  });
}

/** One website form submission, as `/api/lead` stores it. */
async function websiteLead(options: { sensitive?: boolean; config?: object; gpc?: boolean } = {}) {
  const at = new Date(NOW.getTime() - 6 * HOUR);
  const { id: siteId } = await site(options.sensitive ?? false, options.config);
  const browserEventId = randomUUID();
  const click = randomUUID();
  const lead = await world.prisma.lead.create({
    data: {
      siteId,
      source: "web_form",
      browserEventId,
      email: "syn.thetic+tt@example.com",
      phone: "+1 201-555-0142",
      submission: {
        msclkid: `synthetic-msclkid-${click}`,
        ttclid: `synthetic-ttclid-${click}`,
        pageUrl: `https://form.example.com/demo?ttclid=synthetic-ttclid-${click}`,
      },
      submittedAt: at,
      submittedTimeZone: "UTC",
      submittedAtLocal: at.toISOString(),
    },
  });
  await world.prisma.consentRecord.create({
    data: {
      leadId: lead.id,
      adStorage: "granted",
      analyticsStorage: "granted",
      adUserData: "granted",
      adPersonalization: "granted",
      gpc: options.gpc ?? false,
      source: "form",
      recordedAt: at,
    },
  });
  await storeIdentifiers(world.prisma, lead);
  const event = await world.prisma.conversionEvent.create({
    data: {
      leadId: lead.id,
      eventId: browserEventId,
      action: "lead",
      tier: "secondary",
      recordedBy: "website",
      eventTime: at,
      value: 104,
      currency: "USD",
      routingDecision: {},
      ruleVersion: "routing-4",
    },
  });
  return { click, event, job: { kind: "send", conversionEventId: event.id } };
}

const tiktokRequests = (eventId: string) =>
  world.tiktok.requests.filter((r) => r.data[0]?.event_id === eventId);
const ledgerText = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));

describe("a CRM stage", () => {
  it("goes to Microsoft once, as a click ID, goal name, time and value; never to TikTok", async () => {
    const { contact, job } = await contactChange("b2b_saas");
    const microsoft = await world.run("microsoft", job);
    expect(microsoft).toMatchObject({ action: "sql_accepted", state: "accepted" });
    expect(await world.run("tiktok", job)).toMatchObject({
      state: "not_sent_policy",
      reason: "crm_stage_unsupported",
    });
    const msclkid = [...world.microsoft.stored.values()].at(-1);
    expect(msclkid).toEqual({
      MicrosoftClickId: expect.stringMatching(/^synthetic-msclkid-/),
      ConversionName: "synthetic_sql_accepted",
      ConversionTime: "2026-11-30T11:00:00.000Z",
      ConversionValue: 520,
      ConversionCurrencyCode: "USD",
    });
    const { attempts } = await world.rows(microsoft.conversionEventId as string);
    expect(attempts.map((a) => [a.destination, a.mode, a.status])).toEqual([
      ["microsoft", "ingest", "accepted"],
    ]);
    expect(ledgerText(attempts)).not.toMatch(
      /synthetic-msclkid-|4444444444|fake-developer-token|fake-access/,
    );
    expect(ledgerText(attempts)).not.toContain(contact.record.person.email);

    const sends = world.microsoft.requests.length;
    await world.run("microsoft", job);
    expect(world.microsoft.requests).toHaveLength(sends);
  });

  it("needs Microsoft's own click ID", async () => {
    const { job } = await contactChange("b2b_saas", { click_msclkid: "" });
    expect(await world.run("microsoft", job)).toMatchObject({ reason: "no_own_click_id" });
  });

  it("is withheld, with nothing scheduled, where the destination isn't configured", async () => {
    const { job } = await contactChange("b2b_saas");
    const off = { microsoft: undefined, tiktok: undefined };
    const result = await world.run("microsoft", job, off);
    expect(result).toMatchObject({
      state: "not_sent_policy",
      reason: "destination_not_configured",
    });
    expect(world.scheduled).toEqual([]);
  });

  it("makes a Microsoft click under five hours old wait", async () => {
    const { contact, job } = await contactChange("b2b_saas");
    // The CRM record was made 48 hours before NOW, so the click is at most that old.
    world.clock.now = new Date(NOW.getTime() - 45 * HOUR);
    const result = await world.run("microsoft", { ...job });
    expect(result).toMatchObject({ state: "pending", reason: "click_too_recent" });
    expect(world.scheduled[0]).toMatchObject({
      queue: "conversion-microsoft",
      startAfter: new Date(NOW.getTime() - 43 * HOUR),
    });
    expect(contact.id).toBeGreaterThan(0n);
  });

  it("keeps Microsoft's refusal, and sends again only after a redelivery", async () => {
    const { job } = await contactChange("b2b_saas");
    world.microsoft.failNext({
      status: 200,
      body: { PartialErrors: [{ Code: 5606, ErrorCode: "OfflineConversionNameInvalid" }] },
    });
    const refused = await world.run("microsoft", job);
    expect(refused).toMatchObject({ state: "rejected" });
    expect(refused.reason).toContain("5606");
    const sends = world.microsoft.requests.length;
    await world.run("microsoft", job);
    expect(world.microsoft.requests).toHaveLength(sends);
    const sent: unknown[] = [];
    const boss = { send: async (...args: unknown[]) => void sent.push(args) };
    const items = await redeliver(world.prisma, boss as never, {
      destination: "microsoft",
      since: new Date(0),
      conversionEventId: refused.conversionEventId,
      apply: true,
      now: world.deps.now,
    });
    expect(items).toMatchObject([{ action: "reopened", errorClass: "config" }]);
    expect(
      await world.run("microsoft", {
        kind: "send",
        conversionEventId: refused.conversionEventId as string,
      }),
    ).toMatchObject({ state: "accepted" });
  });

  it("sends nothing to Microsoft without a token, and says why", async () => {
    const { job } = await contactChange("b2b_saas");
    const sends = world.microsoft.requests.length;
    const result = await world.run("microsoft", job, {
      microsoft: { customerAccountId: "4444444444", client: world.microsoftClient("revoked") },
    });
    expect(result).toMatchObject({ state: "rejected" });
    expect(result.reason).toMatch(/^auth: token refresh refused/);
    expect(world.microsoft.requests).toHaveLength(sends);
  });
});

describe("the website lead", () => {
  it("goes to TikTok under the browser's event ID, with TikTok's own hashes", async () => {
    const { click, event, job } = await websiteLead();
    expect(await world.run("tiktok", job)).toMatchObject({ state: "accepted" });
    const [request] = tiktokRequests(event.eventId);
    expect(request?.testEventCode).toBe("TEST1");
    expect(request?.data[0]).toEqual({
      event: "Lead",
      event_time: Math.floor(event.eventTime.getTime() / 1000),
      event_id: event.eventId,
      user: {
        ttclid: `synthetic-ttclid-${click}`,
        // No rewriting: the plus tag and dots stay; the phone keeps its plus sign.
        email: [sha("syn.thetic+tt@example.com")],
        phone: [sha("+12015550142")],
      },
      page: { url: "https://form.example.com/demo" },
      properties: { value: 104, currency: "USD" },
    });
    const { attempts } = await world.rows(event.id);
    expect(attempts.map((a) => a.mode)).toEqual(["test_event"]);
    expect(ledgerText(attempts)).not.toMatch(/synthetic-ttclid-|FAKEPIXEL1|[0-9a-f]{64}"\]/);
  });

  it("goes to Microsoft without anything about the person", async () => {
    const { click, job } = await websiteLead();
    expect(await world.run("microsoft", job)).toMatchObject({ state: "accepted" });
    expect(world.microsoft.requests.at(-1)?.rows).toEqual([
      expect.objectContaining({
        MicrosoftClickId: `synthetic-msclkid-${click}`,
        ConversionName: "synthetic_lead",
      }),
    ]);
    expect(JSON.stringify(world.microsoft.requests.at(-1))).not.toMatch(/Hashed|[0-9a-f]{64}/);
  });

  it("of a sensitive site reaches neither by default", async () => {
    const { job } = await websiteLead({ sensitive: true });
    const before = [world.microsoft.requests.length, world.tiktok.requests.length];
    expect(await world.run("microsoft", job)).toMatchObject({
      reason: "sensitive_microsoft_offline_off",
    });
    expect(await world.run("tiktok", job)).toMatchObject({ reason: "sensitive_website_event" });
    expect([world.microsoft.requests.length, world.tiktok.requests.length]).toEqual(before);
  });

  it("of a sensitive site that switched Microsoft on: a neutral name, and no health word", async () => {
    const { job } = await websiteLead({
      sensitive: true,
      config: { sensitiveMicrosoftOffline: "click_id_only" },
    });
    expect(await world.run("microsoft", job)).toMatchObject({ state: "accepted" });
    const request = world.microsoft.requests.at(-1);
    expect(request?.rows[0]?.ConversionName).toBe("synthetic_stage_1");
    expect(Object.keys(request?.rows[0] ?? {}).sort()).toEqual([
      "ConversionCurrencyCode",
      "ConversionName",
      "ConversionTime",
      "ConversionValue",
      "MicrosoftClickId",
    ]);
    expect(JSON.stringify(request)).not.toMatch(HEALTH);
  });

  it("with Global Privacy Control reaches neither", async () => {
    const { job } = await websiteLead({ gpc: true });
    expect(await world.run("microsoft", job)).toMatchObject({ reason: "gpc_opt_out" });
    expect(await world.run("tiktok", job)).toMatchObject({ reason: "gpc_no_location" });
  });
});

describe("a TikTok send with no answer", () => {
  const attempt = (job: object) =>
    createConversionHandler("tiktok", world.deps)({ id: "job", data: job } as Job<unknown>);

  it("is unknown, and its retry is the same event, kept once", async () => {
    const { event, job } = await websiteLead();
    world.tiktok.failNext("hang");
    await expect(attempt(job)).rejects.toThrow("no response");
    expect((await world.rows(event.id)).status).toMatchObject([{ state: "unknown" }]);
    expect(await attempt(job)).toMatchObject({ state: "accepted" });
    const [first, second] = tiktokRequests(event.eventId);
    expect(second?.data).toEqual(first?.data);
  });

  it("is not repeated once TikTok's 48-hour deduplication window has passed", async () => {
    const { event, job } = await websiteLead();
    world.tiktok.failNext("hang");
    await expect(attempt(job)).rejects.toThrow("no response");
    world.clock.now = new Date(NOW.getTime() + 48 * HOUR);
    expect(await attempt(job)).toMatchObject({
      state: "unknown",
      reason: "unknown; retry withheld: dedup_window_passed",
    });
    expect(tiktokRequests(event.eventId)).toHaveLength(1);
    expect((await world.rows(event.id)).status).toMatchObject([
      { state: "unknown", reason: "unknown; retry withheld: dedup_window_passed" },
    ]);
  });
});

describe("the synthetic generator's Microsoft click IDs", () => {
  it("pass the client's rule for anything it sends", () => {
    const clicks = [1, 42, 100].flatMap((seed) =>
      [...demoLeads(seed), ...evalFixtures(seed)].flatMap((l) => l.click?.msclkid ?? []),
    );
    expect(clicks.length).toBeGreaterThan(0);
    for (const msclkid of clicks) {
      const built = buildApplyRequest(
        { action: "lead", sensitive: false, eventTime: NOW, value: 104, msclkid },
        NOW,
      );
      if (!built.ok) throw new Error(built.problems.join("; "));
      expect(sendRuleProblems(built.request)).toEqual([]);
    }
  });
});

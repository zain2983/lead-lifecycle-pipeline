import { purgeLeadPii } from "@repo/crm-hubspot";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { portalMappingFromEnv } from "../src/config.ts";
import { RetryableDeliveryError } from "../src/deliver.ts";
import { SHOWED_STAGE, startWorld, type World } from "./helpers.ts";

let world: World;
beforeEach(async () => {
  world = await startWorld();
});
afterEach(() => world.close());

const saas = () => world.seededContact((lead) => lead.vertical === "b2b_saas");
const rehab = () => world.seededContact((lead) => lead.vertical === "rehab");

/** One simulator SQL change on a seeded SaaS contact. */
async function sql() {
  const contact = saas();
  return { contact, job: await world.change({ objectId: contact.id }) };
}

describe("one synthetic stage change, end to end (fakes)", () => {
  it("records one primary event and sends it once to each destination", async () => {
    const { job } = await sql();
    const google = await world.run("google", job);
    const meta = await world.run("meta", job);
    expect(google).toMatchObject({
      action: "sql_accepted",
      tier: "primary",
      recordedBy: "simulated_sales",
      state: "pending",
      reason: "processing",
    });
    expect(meta).toMatchObject({ conversionEventId: google.conversionEventId, state: "accepted" });
    const id = google.conversionEventId as string;
    const event = await world.prisma.conversionEvent.findUniqueOrThrow({ where: { id } });
    expect(event).toMatchObject({ ruleVersion: "routing-5", currency: "USD" });
    expect(Number(event.value)).toBe(520);
    expect(event.routingDecision).toMatchObject({
      google: { outcome: "send", ruleVersion: "routing-5" },
      meta: { outcome: "send" },
    });

    // validateOnly, then the ingest, with the same transactionId; no user data.
    expect(world.google.ingests.map((i) => i.validateOnly)).toEqual([true, false]);
    expect(world.google.ingests[1]?.body.events?.[0]).toMatchObject({
      transactionId: event.eventId,
      eventTimestamp: "2026-11-30T11:00:00.000Z",
    });
    expect(JSON.stringify(world.google.ingests)).not.toMatch(/userData|sha256/);
    expect(world.meta.requests[0]).toMatchObject({ testEventCode: "TEST1" });
    expect(world.meta.requests[0]?.data[0]).toMatchObject({
      event_name: "sql_accepted",
      event_id: event.eventId,
      action_source: "system_generated",
      custom_data: { value: 520, currency: "USD" },
    });

    // The first status check is 30 minutes after the ingest.
    expect(world.scheduled).toHaveLength(1);
    expect(world.scheduled[0]?.startAfter.toISOString()).toBe("2026-11-30T12:30:00.000Z");
    expect(await world.runNext()).toMatchObject({ state: "accepted" });

    const { status, attempts, checks } = await world.rows(id);
    expect(status.map((s) => [s.destination, s.state])).toEqual([
      ["google", "accepted"],
      ["meta", "accepted"],
    ]);
    expect(attempts.map((a) => [a.destination, a.mode, a.status])).toEqual([
      ["google", "validate_only", "pending"],
      ["google", "ingest", "pending"],
      ["meta", "test_event", "accepted"],
    ]);
    expect(checks.map((c) => [c.requestStatus, c.state])).toEqual([["SUCCESS", "accepted"]]);
    // No identifier in the ledger, hashed or not.
    const ledger = JSON.stringify([attempts, checks], (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    expect(ledger).not.toMatch(
      /synthetic-gclid|synthetic-fbclid|example\.(com|net|org)|2222222222|201555/,
    );
    expect(JSON.stringify(attempts.map((a) => a.requestRedacted))).not.toMatch(
      /"(em|ph)":\["[0-9a-f]{64}/,
    );

    // A succeeded row is never sent again, even by a replayed job.
    await world.run("google", job);
    await world.run("meta", job);
    expect(world.google.ingests).toHaveLength(2);
    expect(world.meta.requests).toHaveLength(1);
    expect(await world.prisma.conversionEvent.count({ where: { leadId: event.leadId } })).toBe(1);
  });

  it("sends a sensitive site's fbc alone, under neutral names", async () => {
    const contact = rehab();
    const job = await world.change({ objectId: contact.id });
    const google = await world.run("google", job);
    await world.run("meta", job);
    expect(google).toMatchObject({ action: "verified" });
    const event = world.meta.requests[0]?.data[0];
    expect(event?.event_name).toBe("stage_3");
    expect(Object.keys(event?.user_data ?? {})).toEqual(["fbc"]);
    expect(event?.custom_data).toEqual({ value: 160, currency: "USD" });
    expect(JSON.stringify([world.meta.requests, world.google.ingests])).not.toMatch(
      /verified|rehab|recovery|harborlight/i,
    );
  });
});

describe("a sensitive site that has not switched Google on (R6)", () => {
  it("withholds Google by name, and still sends Meta", async () => {
    const contact = rehab();
    const job = await world.change({ objectId: contact.id });
    const key = `rehab-off-${world.portalId}`;
    const site = await world.prisma.site.create({
      data: {
        key,
        name: key,
        domain: `${key}.example.com`,
        vertical: "rehab",
        timeZone: "UTC",
        sensitive: true,
      },
    });
    // The contact's lead belongs to the new site before its first conversion.
    await world.prisma.lead.create({
      data: {
        siteId: site.id,
        source: "hubspot_direct",
        hubspotPortalId: world.portalId,
        hubspotContactId: contact.id,
        email: contact.record.person.email,
        syntheticKey: contact.record.key,
        submittedAt: new Date("2026-11-28T12:00:00Z"),
        submittedTimeZone: "UTC",
        submittedAtLocal: "2026-11-28T12:00:00+00:00",
      },
    });
    const google = await world.run("google", job);
    expect(google).toMatchObject({
      state: "not_sent_policy",
      reason: "sensitive_google_offline_off",
    });
    expect(world.google.ingests).toEqual([]);
    expect(await world.run("meta", job)).toMatchObject({ state: "accepted" });
  });
});

describe("withheld and waiting", () => {
  it("records a policy outcome with its rule version, and sends nothing", async () => {
    const contact = world.seededContact((l) => l.vertical === "b2b_saas", {
      consent_ad_user_data: "denied",
      click_fbclid: "",
    });
    const job = await world.change({ objectId: contact.id });
    const google = await world.run("google", job);
    await world.run("meta", job);
    const { status, attempts } = await world.rows(google.conversionEventId as string);
    expect(status.map((s) => [s.destination, s.state, s.reason, s.ruleVersion])).toEqual([
      ["google", "not_sent_policy", "consent_denied", "routing-5"],
      ["meta", "not_sent_policy", "no_own_click_id", "routing-5"],
    ]);
    expect(attempts).toEqual([]);
    expect(world.google.ingests).toEqual([]);
  });

  it("waits, and keeps looking, while a destination has no credentials", async () => {
    const { job } = await sql();
    const result = await world.run("meta", job, { meta: undefined });
    expect(result).toMatchObject({ state: "pending", reason: "waiting_for_credentials" });
    expect(world.scheduled[0]).toMatchObject({
      queue: "conversion-meta",
      startAfter: new Date("2026-11-30T13:00:00Z"),
    });
    // Configured later: the waiting job delivers it.
    expect(await world.runNext("meta")).toMatchObject({ state: "accepted" });
  });

  it("makes a click under six hours old wait, and never takes it from the other platform", async () => {
    const { contact } = await sql();
    // The CRM record was made at 2026-11-28T12:00Z, so the click is at most that old.
    world.clock.now = new Date("2026-11-28T14:00:00Z");
    world.hubspot.mutate.contact(contact.record.person.email, {
      click_fbc: `fb.1.${world.clock.now.getTime() - 60_000}.synthetic-fbclid-x`,
    });
    const job = await world.change({ objectId: contact.id });
    expect(await world.run("google", job)).toMatchObject({
      state: "pending",
      reason: "click_too_recent",
    });
    expect(world.google.ingests).toEqual([]);
    expect(world.scheduled[0]?.startAfter.toISOString()).toBe("2026-11-28T18:00:00.000Z");
  });

  it("refuses a click ID that isn't labelled synthetic, before any request", async () => {
    const contact = world.seededContact((l) => l.vertical === "b2b_saas", {
      click_gclid: "Cj0-looks-real",
    });
    const result = await world.run("google", await world.change({ objectId: contact.id }));
    expect(result).toMatchObject({ state: "rejected" });
    expect(result.reason).toContain("ingest rule");
    expect(world.google.ingests).toEqual([]);
  });

  it("records nothing for a change that isn't a conversion, without reading HubSpot", async () => {
    const { contact } = await sql();
    for (const input of [
      { value: "lead" },
      { sourceId: "999" },
      { property: "hs_lead_status", value: "OPEN" },
      { property: "triage_disposition", value: "qualified", sourceId: "999" },
    ]) {
      const result = await world.run(
        "google",
        await world.change({ objectId: contact.id, ...input }),
      );
      expect(result.outcome).toBe("skipped");
    }
    expect(world.google.ingests).toEqual([]);
    expect(world.hubspot.requests.filter((r) => r.path.includes("0-3"))).toEqual([]);
  });

  it("records simulated triage as a secondary signal under its own name", async () => {
    const contact = world.seededContact((l) => l.vertical === "b2b_saas", {
      triage_source: "simulated_triage",
    });
    const job = await world.change({
      objectId: contact.id,
      property: "triage_disposition",
      value: "qualified",
      sourceId: "999",
    });
    expect(await world.run("meta", job)).toMatchObject({
      action: "mql",
      tier: "secondary",
      recordedBy: "simulated_triage",
    });
  });

  it("sends nothing for a lead whose data was deleted", async () => {
    const { contact, job } = await sql();
    const first = await world.run("meta", job, { meta: undefined });
    await world.prisma.$transaction((tx) => purgeLeadPii(tx, world.portalId, contact.id));
    const after = await world.runNext("meta");
    expect(after).toMatchObject({ state: "not_sent_policy", reason: "privacy_deleted" });
    expect(first.conversionEventId).toBe(after.conversionEventId);
    expect(world.meta.requests).toEqual([]);
    expect(await world.run("google", job)).toMatchObject({
      outcome: "skipped",
      reason: "privacy_deleted",
    });
  });
});

describe("deals", () => {
  it("resolves the contact, and keys the event by the deal", async () => {
    const contact = saas();
    const dealId = world.hubspot.mutate.addDeal({ amount: "2400" }, [contact.id.toString()]);
    const won = await world.change({ objectType: "deal", objectId: dealId, value: "closedwon" });
    const result = await world.run("meta", won);
    expect(result).toMatchObject({ action: "closed_won", state: "accepted" });
    const event = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { id: result.conversionEventId },
    });
    expect([event.occurrenceKey, Number(event.value)]).toEqual([dealId, 2400]);
    const showed = await world.change({
      objectType: "deal",
      objectId: dealId,
      value: SHOWED_STAGE,
    });
    expect(await world.run("meta", showed)).toMatchObject({ action: "showed" });
  });

  it("sends no value for a deal in another currency, never its amount labelled USD", async () => {
    const contact = saas();
    const dealId = world.hubspot.mutate.addDeal({ amount: "2400", deal_currency_code: "EUR" }, [
      contact.id.toString(),
    ]);
    const won = await world.change({ objectType: "deal", objectId: dealId, value: "closedwon" });
    const result = await world.run("meta", won);
    expect(result).toMatchObject({ action: "closed_won" });
    const event = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { id: result.conversionEventId },
    });
    expect([event.value, event.currency]).toEqual([null, null]);
  });

  it("keeps the amount of a deal in USD, in either spelling", async () => {
    const contact = saas();
    const dealId = world.hubspot.mutate.addDeal({ amount: "2400", deal_currency_code: "usd" }, [
      contact.id.toString(),
    ]);
    const won = await world.change({ objectType: "deal", objectId: dealId, value: "closedwon" });
    const result = await world.run("meta", won);
    const event = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { id: result.conversionEventId },
    });
    expect([Number(event.value), event.currency]).toEqual([2400, "USD"]);
  });

  it("doesn't guess which contact of several converted", async () => {
    const dealId = world.hubspot.mutate.addDeal({}, [saas().id.toString(), "42"]);
    const job = await world.change({ objectType: "deal", objectId: dealId, value: "closedwon" });
    expect(await world.run("meta", job)).toMatchObject({ reason: "deal_has_several_contacts" });
  });
});

describe("the ledger under failure", () => {
  it("calls a Meta timeout unknown, retries the same event, and Meta keeps one copy", async () => {
    const { job } = await sql();
    world.meta.failNext("hang");
    await expect(world.run("meta", job)).rejects.toThrow(RetryableDeliveryError);
    const event = await world.prisma.conversionEvent.findFirstOrThrow({
      where: { crmEventId: BigInt(job.crmEventId) },
    });
    let ledger = await world.rows(event.id);
    expect(ledger.status[0]).toMatchObject({ state: "unknown" });
    expect(ledger.attempts[0]).toMatchObject({ status: "unknown", httpStatus: null });
    expect(await world.run("meta", job)).toMatchObject({ state: "accepted" });
    ledger = await world.rows(event.id);
    expect(ledger.attempts.map((a) => a.status)).toEqual(["unknown", "accepted"]);
    expect(world.meta.requests.map((r) => r.data[0]?.event_id)).toEqual([
      event.eventId,
      event.eventId,
    ]);
  });

  it("keeps an unanswered send unknown when the retry is no longer allowed", async () => {
    const { job } = await sql();
    world.meta.failNext("hang");
    await expect(world.run("meta", job)).rejects.toThrow();
    world.clock.now = new Date("2026-12-20T00:00:00Z");
    const result = await world.run("meta", job);
    const { status } = await world.rows(result.conversionEventId as string);
    expect(status[0]).toMatchObject({
      state: "unknown",
      reason: "unknown; retry withheld: too_old",
    });
  });

  it("retries a rate limit and keeps a bad request rejected", async () => {
    const { job } = await sql();
    world.meta.failNext({ status: 429, body: { error: { code: 4 } } });
    await expect(world.run("meta", job)).rejects.toThrow(RetryableDeliveryError);
    world.meta.failNext({ status: 400, body: { error: { code: 100, message: "Invalid" } } });
    const result = await world.run("meta", job);
    expect(result).toMatchObject({ state: "rejected" });
    await world.run("meta", job);
    expect(world.meta.requests).toHaveLength(2);
  });

  it("calls an unanswered ingest unknown and resends the same transactionId", async () => {
    const { job } = await sql();
    world.google.failNext("/v1/events:ingest", { status: 200, body: {} });
    world.google.failNext("/v1/events:ingest", "hang");
    await expect(world.run("google", job)).rejects.toThrow(RetryableDeliveryError);
    const again = await world.run("google", job);
    expect(again).toMatchObject({ reason: "processing" });
    const ids = world.google.ingests.map((i) => i.body.events?.[0]?.transactionId);
    expect(new Set(ids).size).toBe(1);
    const { attempts } = await world.rows(again.conversionEventId as string);
    expect(attempts.map((a) => [a.mode, a.status])).toEqual([
      ["validate_only", "pending"],
      ["ingest", "unknown"],
      ["validate_only", "pending"],
      ["ingest", "pending"],
    ]);
  });

  it("schedules the poll again, without resending, if the job died after the ingest", async () => {
    const { job } = await sql();
    await expect(
      world.run("google", job, {
        schedule: async () => {
          throw new Error("queue unreachable");
        },
      }),
    ).rejects.toThrow("queue unreachable");
    expect(await world.run("google", job)).toMatchObject({ reason: "processing" });
    expect(world.google.ingests).toHaveLength(2);
    expect(world.scheduled).toHaveLength(1);
  });

  it.each([
    ["PARTIAL_SUCCESS", "partial", "PROCESSING_ERROR_REASON_CLICK_NOT_FOUND"],
    ["FAILED", "rejected", "PROCESSING_ERROR_REASON_INVALID_GCLID"],
  ] as const)("records %s as Google worded it, and never resends", async (answer, state, word) => {
    const { job } = await sql();
    world.google.willAnswer(answer);
    const sent = await world.run("google", job);
    expect(await world.runNext()).toMatchObject({ state, reason: expect.stringContaining(word) });
    await world.run("google", job);
    expect(world.google.ingests).toHaveLength(2);
    const { checks } = await world.rows(sent.conversionEventId as string);
    expect(JSON.stringify(checks[0]?.response)).toContain(word);
  });

  it("sends again after a too-recent click, three times at most", async () => {
    const { job } = await sql();
    world.google.willAnswer("TOO_RECENT_CLICK", "TOO_RECENT_CLICK", "TOO_RECENT_CLICK");
    await world.run("google", job);
    for (const round of [1, 2]) {
      expect(await world.runNext()).toMatchObject({ reason: "too_recent_click" });
      expect(world.scheduled[0]?.data.kind).toBe("send");
      expect(await world.runNext()).toMatchObject({ reason: "processing" });
      expect(world.google.ingests).toHaveLength(2 + 2 * round);
    }
    expect(await world.runNext()).toMatchObject({
      state: "rejected",
      reason: "FAILED: PROCESSING_ERROR_REASON_TOO_RECENT_CLICK x1",
    });
    expect(world.scheduled).toEqual([]);
  });

  it("polls for 24 hours, then calls it unknown", async () => {
    await world.close();
    world = await startWorld();
    const { job } = await sql();
    world.google.willAnswer("PROCESSING");
    const sent = await world.run("google", job);
    let last: Record<string, string> = sent;
    while (world.scheduled.length > 0) last = await world.runNext();
    expect(last).toMatchObject({ state: "unknown", reason: "no final status after 24 hours" });
    const { checks } = await world.rows(sent.conversionEventId as string);
    expect(checks.length).toBeGreaterThan(20);
    expect(checks.length).toBeLessThan(30);
    expect(world.clock.now.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(world.google.ingests).toHaveLength(2);
  });
});

describe("mapping settings", () => {
  it("refuses a simulator sourceId that also syncs or seeds", () => {
    expect(() =>
      portalMappingFromEnv({
        HUBSPOT_SALES_SIM_SOURCE_IDS: "1:55",
        HUBSPOT_INTEGRATION_SOURCE_IDS: "1:44,1:55",
        HUBSPOT_SHOWED_STAGE_IDS: undefined,
      }),
    ).toThrow(/own service key/);
    const mapping = portalMappingFromEnv({
      HUBSPOT_SALES_SIM_SOURCE_IDS: "1:55",
      HUBSPOT_INTEGRATION_SOURCE_IDS: "1:44",
      HUBSPOT_SHOWED_STAGE_IDS: "1:900",
    });
    expect(mapping(1n)).toEqual({ salesSimulatorSourceIds: ["55"], showedStageId: "900" });
    expect(mapping(2n)).toEqual({ salesSimulatorSourceIds: [], showedStageId: null });
  });
});

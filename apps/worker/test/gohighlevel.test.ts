import { randomUUID } from "node:crypto";
import { AD_DESTINATIONS, type AdDestinationName, loadEnv } from "@repo/core";
import {
  GoHighLevelError,
  gohighlevelConfig,
  parseWebhook,
  registerOwnWrite,
} from "@repo/crm-gohighlevel";
import {
  FakeGoHighLevelReader,
  type FixtureEvent,
  fakeId,
  webhookBody,
} from "@repo/crm-gohighlevel/testing";
import { createPrismaClient, Prisma, type PrismaClient } from "@repo/db";
import {
  createConversionHandler,
  createRecordHandler,
  type DeliveryDeps,
  type FollowUp,
  ingestGoHighLevelEvent,
  QUEUE_OF,
  RetryableDeliveryError,
} from "@repo/delivery";
import { createDataManagerClient, refreshTokenSource } from "@repo/dest-google-datamanager";
import { startFakeDataManager } from "@repo/dest-google-datamanager/testing";
import { createMetaClient } from "@repo/dest-meta-capi";
import { startFakeMeta } from "@repo/dest-meta-capi/testing";
import {
  CONVERSION_RECORD_QUEUE,
  ensureQueues,
  type Job,
  PermanentJobError,
  type PgBoss,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * The offline path end to end: verified webhook body → intake → real pg-boss jobs → the conversion handlers →
 * ledger, with in-process fakes for Meta, Google and HighLevel's reads. Real Postgres; nothing leaves the
 * machine.
 */
const NOW = new Date("2026-11-30T12:00:00Z");
const at = (time: string) => new Date(`2026-11-30T${time}Z`);

let prisma: PrismaClient;
let schema: IsolatedSchema;
let boss: PgBoss;
let meta: Awaited<ReturnType<typeof startFakeMeta>>;
let google: Awaited<ReturnType<typeof startFakeDataManager>>;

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

async function startWorld() {
  const locationId = fakeId();
  const config = gohighlevelConfig({
    locationIds: locationId,
    salesPipelineIds: "sales",
    sqlStageIds: "stage-sql",
    showedStageIds: "stage-showed",
  });
  const now = () => NOW;
  const log = () => {};
  const reader = new FakeGoHighLevelReader();
  const followUps: FollowUp[] = [];
  const actions = ["sql_accepted", "showed", "closed_won", "stage_3", "stage_5"];
  const deps: DeliveryDeps = {
    prisma,
    clientFor: () => {
      throw new Error("no HubSpot in this test");
    },
    mappingFor: () => ({ salesSimulatorSourceIds: [], showedStageId: null }),
    google: {
      loginAccountId: "1111111111",
      operatingAccountId: "2222222222",
      conversionActionIds: new Map(actions.map((name, i) => [`synthetic_${name}`, `${100 + i}`])),
      client: createDataManagerClient({
        baseUrl: google.url,
        timeoutMs: 1_000,
        now,
        tokens: refreshTokenSource({
          clientId: "id",
          clientSecret: "secret",
          refreshToken: google.refreshToken,
          tokenUrl: google.tokenUrl,
        }),
      }),
    },
    meta: {
      client: createMetaClient({
        datasetId: "100000000000001",
        accessToken: "fake",
        testEventCode: "TEST1",
        baseUrl: meta.url,
        timeoutMs: 1_000,
      }),
    },
    gohighlevel: { config, reader },
    schedule: async (followUp) => void followUps.push(followUp),
    now,
    log,
  };

  /** A web-form lead of a fictional site, with a click ID and granted consent. */
  async function ourLead(vertical: "b2b_saas" | "rehab" = "b2b_saas") {
    const key = `ghl-${randomUUID()}`;
    const site = await prisma.site.create({
      data: {
        key,
        name: key,
        domain: `${key}.example.com`,
        vertical,
        sensitive: vertical === "rehab",
        routingConfig: vertical === "rehab" ? { sensitiveGoogleOffline: "click_id_only" } : {},
        timeZone: "UTC",
      },
    });
    const submittedAt = new Date("2026-11-29T09:00:00Z");
    const email = `${key}@example.com`;
    const lead = await prisma.lead.create({
      data: {
        source: "web_form",
        browserEventId: randomUUID(),
        siteId: site.id,
        email,
        submission: { gclid: `synthetic-gclid-${key}`, fbclid: `synthetic-fbclid-${key}` },
        submittedAt,
        submittedTimeZone: "UTC",
        submittedAtLocal: submittedAt.toISOString(),
      },
    });
    await prisma.consentRecord.create({
      data: {
        leadId: lead.id,
        adStorage: "granted",
        analyticsStorage: "granted",
        adUserData: "granted",
        adPersonalization: "granted",
        gpc: false,
        source: "form",
        recordedAt: submittedAt,
      },
    });
    return { id: lead.id, email };
  }

  /** Deliver one webhook, as the route does after checking it. */
  async function deliverWebhook(input: Omit<FixtureEvent, "locationId">) {
    const parsed = parseWebhook(JSON.stringify(webhookBody({ locationId, ...input })));
    if (parsed.kind !== "event") throw new Error(`bad fixture: ${JSON.stringify(parsed)}`);
    return ingestGoHighLevelEvent({ prisma, boss, log }, parsed.event);
  }

  /** A lead of ours, known to HighLevel as a contact, with an opportunity. */
  async function known(vertical?: "b2b_saas" | "rehab") {
    const lead = await ourLead(vertical);
    const contactId = fakeId();
    await deliverWebhook({
      type: "ContactCreate",
      id: contactId,
      at: at("09:30:00"),
      fields: { email: lead.email },
    });
    return { ...lead, contactId, opportunity: fakeId() };
  }

  type Opportunity = { contactId: string; opportunity: string };
  const stage = (
    o: Opportunity,
    pipelineStageId: string,
    over: Partial<FixtureEvent> & { fields?: Record<string, unknown> } = {},
  ): Omit<FixtureEvent, "locationId"> => ({
    type: "OpportunityStageUpdate",
    id: o.opportunity,
    at: at("11:00:00"),
    ...over,
    fields: {
      contactId: o.contactId,
      pipelineId: "sales",
      pipelineStageId,
      status: "open",
      ...over.fields,
    },
  });
  const won = (o: Opportunity, over: Parameters<typeof stage>[2] = {}) =>
    stage(o, "stage-last", {
      ...over,
      type: "OpportunityStatusUpdate",
      fields: { status: "won", ...over.fields },
    });

  type Recorded = Record<string, unknown> & {
    conversionEventId?: string;
    destinations?: Partial<Record<AdDestinationName, string>>;
  };

  /** One result per destination: its send, run now, or what the fan-out settled. */
  async function fannedOut(recorded: Recorded) {
    const { destinations, conversionEventId, action } = recorded;
    const sends = followUps.splice(0);
    followUps.push(...sends.filter((f) => f.queue === CONVERSION_RECORD_QUEUE));
    if (!destinations) return [recorded as Record<string, unknown>];
    const results: Record<string, unknown>[] = [];
    for (const destination of AD_DESTINATIONS) {
      const send = sends.find((f) => f.queue === QUEUE_OF[destination]);
      if (destinations[destination] === "queued" && send) {
        const job = { id: send.id, data: send.data } as unknown as Job<unknown>;
        const result = (await createConversionHandler(destination, deps)(job)) as object;
        results.push({ destination, action, ...result });
      } else {
        const status = await prisma.deliveryStatus.findFirst({
          where: { conversionEventId, destination },
        });
        results.push({ destination, action, state: status?.state, reason: status?.reason });
      }
    }
    return results;
  }

  const rows = (objectId: string) =>
    prisma.goHighLevelEvent.findMany({
      where: { locationId, objectId },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    });

  /** Run this location's waiting jobs, as the worker would, in the order pg-boss gives them. */
  async function work() {
    const results: Record<string, unknown>[] = [];
    const ids = new Set(
      (await prisma.goHighLevelEvent.findMany({ where: { locationId } })).map((r) => `${r.id}`),
    );
    const record = createRecordHandler(deps);
    for (;;) {
      const jobs = await boss.fetch<{ ghlChangeId: string }>(CONVERSION_RECORD_QUEUE, {
        batchSize: 20,
      });
      if (jobs.length === 0) break;
      for (const job of jobs) {
        if (ids.has(job.data.ghlChangeId)) {
          results.push(...(await fannedOut((await record(job as Job<unknown>)) as Recorded)));
        }
        await boss.complete(CONVERSION_RECORD_QUEUE, job.id);
      }
    }
    return results;
  }

  /** Run one stored change's job directly. */
  async function runJob(objectId: string) {
    const row = (await rows(objectId)).at(-1);
    const job = { id: "j", data: { kind: "gohighlevel_change", ghlChangeId: `${row?.id}` } };
    return createRecordHandler(deps)(job as unknown as Job<unknown>);
  }

  const events = (leadId: string) =>
    prisma.conversionEvent.findMany({ where: { leadId }, orderBy: { eventTime: "asc" } });

  return {
    locationId,
    config,
    deps,
    reader,
    followUps,
    ourLead,
    known,
    deliverWebhook,
    stage,
    won,
    work,
    runJob,
    rows,
    events,
  };
}

let world: Awaited<ReturnType<typeof startWorld>>;
beforeEach(async () => {
  await meta?.close();
  await google?.close();
  meta = await startFakeMeta({
    datasetId: "100000000000001",
    accessToken: "fake",
    now: () => NOW,
  });
  google = await startFakeDataManager();
  world = await startWorld();
});
afterAll(async () => {
  await meta?.close();
  await google?.close();
});

describe("an opportunity's change", () => {
  it("records one conversion and sends it once to each configured destination", async () => {
    const lead = await world.known();
    expect(
      await world.deliverWebhook(world.won(lead, { fields: { monetaryValue: 4200 } })),
    ).toEqual({ stored: true, queued: 1 });
    const results = await world.work();
    expect(results.map((r) => [r.destination, r.action, r.state, r.reason])).toEqual([
      ["google", "closed_won", "pending", expect.anything()],
      ["meta", "closed_won", "accepted", null],
      // Neither is configured in this world: withheld, no job.
      ["microsoft", "closed_won", "not_sent_policy", "destination_not_configured"],
      ["tiktok", "closed_won", "not_sent_policy", "destination_not_configured"],
    ]);
    const [event, ...others] = await world.events(lead.id);
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      action: "closed_won",
      occurrenceKey: lead.opportunity,
      tier: "primary",
      recordedBy: "person",
      ruleVersion: "routing-5",
      currency: "USD",
      crmEventId: null,
      routingDecision: { google: { outcome: "send" }, meta: { outcome: "send" } },
    });
    expect(Number(event?.value)).toBe(4200);
    expect(event?.eventTime.toISOString()).toBe("2026-11-30T11:00:00.000Z");
    expect(world.reader.reads).toEqual([]);
    expect((await world.rows(lead.opportunity))[0]).toMatchObject({
      outcome: "converted",
      conversionEventId: event?.id,
      mappingVersion: "ghl-stage-1",
    });
    expect(meta.requests).toHaveLength(1);
    expect(meta.requests[0]?.data[0]).toMatchObject({ event_id: event?.eventId });
    expect(google.ingests.map((i) => i.validateOnly)).toEqual([true, false]);
    expect(await prisma.deliveryStatus.count({ where: { conversionEventId: event?.id } })).toBe(4);
  });

  it("does nothing new for a duplicate delivery, a repeated stage or a replayed job", async () => {
    const lead = await world.known();
    const change = world.won(lead, { webhookId: randomUUID(), fields: { monetaryValue: 100 } });
    await world.deliverWebhook(change);
    await world.work();
    expect(await world.deliverWebhook(change)).toEqual({ stored: false, queued: 0 });
    expect(await world.work()).toEqual([]);
    // Another webhook saying the same: the same event ID, no second send.
    await world.deliverWebhook(world.won(lead, { at: at("11:10:00") }));
    await world.work();
    await world.runJob(lead.opportunity);
    expect(await world.events(lead.id)).toHaveLength(1);
    expect(meta.requests).toHaveLength(1);
    expect(google.ingests).toHaveLength(2);
  });

  it("takes each change's own time, whatever order they arrive in", async () => {
    const lead = await world.known();
    await world.deliverWebhook(world.won(lead, { at: at("11:30:00") }));
    await world.deliverWebhook(world.stage(lead, "stage-showed", { at: at("10:30:00") }));
    await world.deliverWebhook(world.stage(lead, "stage-sql", { at: at("10:00:00") }));
    await world.deliverWebhook(world.stage(lead, "stage-new", { at: at("09:50:00") }));
    await world.work();
    expect((await world.events(lead.id)).map((e) => [e.action, e.eventTime.toISOString()])).toEqual(
      [
        ["sql_accepted", "2026-11-30T10:00:00.000Z"],
        ["showed", "2026-11-30T10:30:00.000Z"],
        ["closed_won", "2026-11-30T11:30:00.000Z"],
      ],
    );
    expect((await world.rows(lead.opportunity))[0]?.outcome).toBe("no_stage_change");
  });

  it("ignores our own write coming back", async () => {
    const lead = await world.known();
    await registerOwnWrite(
      prisma,
      {
        locationId: world.locationId,
        opportunityId: lead.opportunity,
        field: "stage",
        value: "stage-sql",
      },
      at("10:59:58"),
    );
    await world.deliverWebhook(world.stage(lead, "stage-sql"));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "own_change" }]);
    expect(await world.events(lead.id)).toEqual([]);
    // A later stage nobody here wrote still counts.
    await world.deliverWebhook(world.stage(lead, "stage-showed", { at: at("11:20:00") }));
    await world.work();
    expect((await world.events(lead.id)).map((e) => e.action)).toEqual(["showed"]);
  });

  it("converts nothing in a pipeline nobody declared", async () => {
    const lead = await world.known();
    await world.deliverWebhook(world.won(lead, { fields: { pipelineId: "automation" } }));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "not_a_sales_pipeline" }]);
    expect(await world.events(lead.id)).toEqual([]);
  });

  it("is sent under neutral names with a fixed value on a sensitive site", async () => {
    const lead = await world.known("rehab");
    await world.deliverWebhook(world.won(lead, { fields: { monetaryValue: 99999 } }));
    await world.work();
    const [event] = await world.events(lead.id);
    expect(event).toMatchObject({ action: "admit" });
    expect(Number(event?.value)).toBe(400);
    expect(meta.requests[0]?.data[0]?.event_name).toBe("stage_5");
  });

  it("records nothing for a deleted person", async () => {
    const lead = await world.known();
    await prisma.lead.update({
      where: { id: lead.id },
      data: { email: null, submission: Prisma.DbNull, piiPurgedAt: NOW },
    });
    await world.deliverWebhook(world.won(lead));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "privacy_deleted" }]);
  });
});

describe("linking and reading back", () => {
  const stranger = () => ({ contactId: fakeId(), opportunity: fakeId() });

  it("waits for a link, and records the change when a contact event makes it", async () => {
    const lead = await world.ourLead();
    const o = stranger();
    await world.deliverWebhook(world.stage(o, "stage-sql"));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "not_linked" }]);
    expect(
      await world.deliverWebhook({
        type: "ContactUpdate",
        id: o.contactId,
        fields: { email: lead.email },
      }),
    ).toEqual({ stored: true, queued: 1 });
    await world.work();
    expect((await world.events(lead.id)).map((e) => e.action)).toEqual(["sql_accepted"]);
  });

  it("reads the contact to link it, and queues the changes that were waiting", async () => {
    const lead = await world.ourLead();
    const o = stranger();
    await world.deliverWebhook(world.stage(o, "stage-sql", { at: at("10:00:00") }));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "not_linked" }]);
    world.reader.contacts.set(o.contactId, { email: lead.email });
    await world.deliverWebhook(world.stage(o, "stage-showed"));
    await world.work();
    expect(
      await prisma.goHighLevelContactLink.findFirst({ where: { contactId: o.contactId } }),
    ).toMatchObject({ leadId: lead.id, matchedBy: "contact_read" });
    const queued = world.followUps.filter((f) => f.queue === CONVERSION_RECORD_QUEUE);
    expect(queued).toHaveLength(1);
    const [again] = queued;
    await createRecordHandler(world.deps)({ ...again } as unknown as Job<unknown>);
    expect((await world.events(lead.id)).map((e) => e.action)).toEqual(["sql_accepted", "showed"]);
  });

  it("makes no link when the waiting changes can't be queued, so the retry does both", async () => {
    const lead = await world.ourLead();
    const o = stranger();
    await world.deliverWebhook(world.stage(o, "stage-sql", { at: at("10:00:00") }));
    await world.work();
    world.reader.contacts.set(o.contactId, { email: lead.email });
    await world.deliverWebhook(world.stage(o, "stage-showed"));
    const down = async () => {
      throw new Error("queue unavailable");
    };
    const rows = await world.rows(o.opportunity);
    const job = {
      id: "j",
      data: { kind: "gohighlevel_change", ghlChangeId: `${rows.at(-1)?.id}` },
    } as unknown as Job<unknown>;
    await expect(createRecordHandler({ ...world.deps, schedule: down })(job)).rejects.toThrow(
      "queue unavailable",
    );
    expect(await prisma.goHighLevelContactLink.count({ where: { contactId: o.contactId } })).toBe(
      0,
    );
    await createRecordHandler(world.deps)(job);
    expect(world.followUps.filter((f) => f.queue === CONVERSION_RECORD_QUEUE)).toHaveLength(1);
  });

  it("reads the opportunity for a missing contact and amount", async () => {
    const lead = await world.known();
    world.reader.opportunities.set(lead.opportunity, {
      contactId: lead.contactId,
      monetaryValue: 250,
    });
    await world.deliverWebhook(world.won(lead, { fields: { contactId: null } }));
    await world.work();
    expect(Number((await world.events(lead.id))[0]?.value)).toBe(250);
    expect((await world.rows(lead.opportunity))[0]?.contactId).toBe(lead.contactId);
  });

  it("records no value rather than inventing one", async () => {
    const lead = await world.known();
    await world.deliverWebhook(world.won(lead));
    await world.work();
    expect((await world.events(lead.id))[0]?.value).toBeNull();
  });

  it("never takes a missing stage from a read", async () => {
    const lead = await world.known();
    await world.deliverWebhook(world.stage(lead, "x", { fields: { pipelineStageId: null } }));
    expect(await world.work()).toEqual([{ outcome: "skipped", reason: "field_missing" }]);
    expect(world.reader.reads).toEqual([]);
  });

  it("retries a failed read after HighLevel's wait, and holds what a person must fix", async () => {
    const o = stranger();
    await world.deliverWebhook(world.stage(o, "stage-sql"));
    world.reader.contacts.set(
      o.contactId,
      new GoHighLevelError("burst", "rate_limited", 429, 10_000),
    );
    const slow = await world.runJob(o.opportunity).catch((e: Error) => e);
    expect(slow).toBeInstanceOf(RetryableDeliveryError);
    expect(slow).toMatchObject({ errorClass: "rate_limited", retryAfterMs: 10_000 });
    world.reader.contacts.set(o.contactId, new GoHighLevelError("refused", "auth", 401));
    await expect(world.runJob(o.opportunity)).rejects.toThrow(PermanentJobError);
    expect((await world.rows(o.opportunity))[0]?.outcome).toBeNull();
  });

  it("holds the job when GoHighLevel isn't configured, and skips another location's", async () => {
    const o = stranger();
    await world.deliverWebhook(world.stage(o, "stage-sql"));
    const [row] = await world.rows(o.opportunity);
    const job = {
      id: "j",
      data: { kind: "gohighlevel_change", ghlChangeId: `${row?.id}` },
    } as unknown as Job<unknown>;
    await expect(
      createRecordHandler({ ...world.deps, gohighlevel: undefined })(job),
    ).rejects.toThrow(PermanentJobError);
    const elsewhere = gohighlevelConfig({ locationIds: fakeId() });
    expect(
      await createRecordHandler({ ...world.deps, gohighlevel: { config: elsewhere } })(job),
    ).toEqual({ outcome: "skipped", reason: "other_location" });
  });
});

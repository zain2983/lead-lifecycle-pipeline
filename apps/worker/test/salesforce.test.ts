import { randomUUID } from "node:crypto";
import { AD_DESTINATIONS, type AdDestinationName, loadEnv } from "@repo/core";
import {
  ALL_CHANGES_TOPIC,
  readReplayCursor,
  SalesforceContractError,
  salesforceConfig,
} from "@repo/crm-salesforce";
import {
  FakePubSubClient,
  FakeRecordReader,
  type FixtureChange,
  fakeId,
} from "@repo/crm-salesforce/testing";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import {
  createConversionHandler,
  createRecordHandler,
  type DeliveryDeps,
  type FollowUp,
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
import { reconcile, trace } from "@repo/reconciliation";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { consumeSalesforce, rereadSalesforceGaps } from "../src/salesforce.ts";

/**
 * The offline path end to end: fake event bus → intake → real pg-boss jobs → the conversion handlers →
 * ledger, with in-process fakes for Meta and Google. Real Postgres; nothing leaves the machine.
 */
const NOW = new Date("2026-11-30T12:00:00Z");
const at = (time: string) => Date.parse(`2026-11-30T${time}Z`);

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
  const sales = fakeId("005");
  const integration = fakeId("005");
  const config = salesforceConfig({
    orgId: fakeId("00D"),
    integrationUserIds: integration,
    salesUserIds: sales,
    showedStageNames: "Meeting Showed",
  });
  const now = () => NOW;
  const logged: Record<string, unknown>[] = [];
  const log = (line: Record<string, unknown>) => void logged.push(line);
  const reader = new FakeRecordReader();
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
    salesforce: { config, reader },
    schedule: async () => {},
    now,
    log,
  };
  const intake = { prisma, boss, config, now, log };
  const bus = new FakePubSubClient();
  const consume = () => consumeSalesforce(intake, bus);

  /** A web-form lead of a fictional site, with a click ID and granted consent. */
  async function ourLead(vertical: "b2b_saas" | "rehab" = "b2b_saas") {
    const key = `sf-${randomUUID()}`;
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

  /** A lead of ours, known in Salesforce as a Lead record converted into an opportunity. */
  async function converted(vertical?: "b2b_saas" | "rehab") {
    const lead = await ourLead(vertical);
    const record = fakeId("00Q");
    const opportunity = fakeId("006");
    bus.publish(
      {
        entity: "Lead",
        recordIds: [record],
        changeType: "CREATE",
        commitUser: integration,
        commitTimestamp: at("09:30:00"),
        fields: { Email: lead.email, Status: "Open - Not Contacted" },
      },
      {
        // Converted by the integration here, so that only the opportunity's changes count.
        entity: "Lead",
        recordIds: [record],
        commitUser: integration,
        commitTimestamp: at("09:40:00"),
        fields: { IsConverted: true, ConvertedOpportunityId: opportunity },
      },
    );
    await consume();
    return { ...lead, record, opportunity };
  }

  const stage = (
    recordIds: string | string[],
    value: string,
    over: Partial<FixtureChange> = {},
  ): FixtureChange => ({
    entity: "Opportunity",
    recordIds: [recordIds].flat(),
    commitUser: sales,
    commitTimestamp: at("11:00:00"),
    fields: { StageName: value },
    ...over,
  });

  type Recorded = Record<string, unknown> & {
    conversionEventId?: string;
    destinations?: Partial<Record<AdDestinationName, string>>;
  };

  /** One result per destination: its send, run now, or what the fan-out settled. */
  async function fannedOut(recorded: Recorded, sends: FollowUp[]) {
    const { destinations, conversionEventId, action } = recorded;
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
    sends.length = 0;
    return results;
  }

  /** Run this org's waiting jobs, as the worker would, in the order pg-boss gives them. */
  async function work() {
    const results: Record<string, unknown>[] = [];
    const ids = new Set(
      (
        await prisma.salesforceChangeEvent.findMany({
          where: { orgId: config.orgId },
          select: { id: true },
        })
      ).map((row) => row.id.toString()),
    );
    const sends: FollowUp[] = [];
    const record = createRecordHandler({
      ...deps,
      schedule: async (followUp) => void sends.push(followUp),
    });
    for (;;) {
      const jobs = await boss.fetch<{ changeId: string }>(CONVERSION_RECORD_QUEUE, {
        batchSize: 20,
      });
      if (jobs.length === 0) break;
      for (const job of jobs) {
        if (ids.has(job.data.changeId)) {
          results.push(
            ...(await fannedOut((await record(job as Job<unknown>)) as Recorded, sends)),
          );
        }
        await boss.complete(CONVERSION_RECORD_QUEUE, job.id);
      }
    }
    return results;
  }

  const rows = (recordId: string) =>
    prisma.salesforceChangeEvent.findMany({
      where: { orgId: config.orgId, recordId },
      orderBy: [{ commitTimestamp: "asc" }, { id: "asc" }],
    });
  const events = (leadId: string) =>
    prisma.conversionEvent.findMany({ where: { leadId }, orderBy: { eventTime: "asc" } });

  return {
    config,
    sales,
    integration,
    deps,
    intake,
    bus,
    consume,
    reader,
    logged,
    ourLead,
    converted,
    stage,
    work,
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

describe("an opportunity's stage change", () => {
  it("records one conversion and sends it once to each destination", async () => {
    const lead = await world.converted();
    world.reader.records.set(lead.opportunity, { StageName: "Closed Won", Amount: 4200 });
    world.bus.publish(world.stage(lead.opportunity, "Closed Won"));
    expect(await world.consume()).toMatchObject({ stored: 1, queued: 1, replayRefused: false });
    const results = await world.work();
    expect(results.map((r) => [r.destination, r.action, r.state])).toEqual([
      ["google", "closed_won", "pending"],
      ["meta", "closed_won", "accepted"],
      // Neither is configured in this world.
      ["microsoft", "closed_won", "not_sent_policy"],
      ["tiktok", "closed_won", "not_sent_policy"],
    ]);
    const [event, ...others] = await world.events(lead.id);
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      action: "closed_won",
      occurrenceKey: lead.opportunity,
      tier: "primary",
      recordedBy: "person",
      ruleVersion: "routing-3",
      currency: "USD",
      crmEventId: null,
      routingDecision: { google: { outcome: "send" }, meta: { outcome: "send" } },
    });
    // The amount wasn't in the change, so the record was read, once.
    expect(Number(event?.value)).toBe(4200);
    expect(world.reader.reads).toHaveLength(1);
    expect(event?.eventTime.toISOString()).toBe("2026-11-30T11:00:00.000Z");
    expect((await world.rows(lead.opportunity))[0]).toMatchObject({
      outcome: "converted",
      conversionEventId: event?.id,
      mappingVersion: "sf-stage-1",
    });
    expect(meta.requests).toHaveLength(1);
    expect(meta.requests[0]?.data[0]).toMatchObject({ event_id: event?.eventId });
    expect(google.ingests.map((i) => i.validateOnly)).toEqual([true, false]);
    expect(await prisma.deliveryStatus.count({ where: { conversionEventId: event?.id } })).toBe(4);
  });

  it("does nothing new when the same change is delivered or handled again", async () => {
    const lead = await world.converted();
    const change = world.stage(lead.opportunity, "Closed Won", {
      fields: { StageName: "Closed Won", Amount: 100 },
      transactionKey: randomUUID(),
    });
    world.bus.publish(change);
    await world.consume();
    await world.work();
    // The same change again, under a new replay ID.
    world.bus.publish(change);
    expect(await world.consume()).toMatchObject({ events: 1, stored: 0, queued: 0 });
    expect(await world.work()).toEqual([]);
    // And the whole stream again, as after a lost cursor.
    await prisma.salesforceReplayCursor.deleteMany({ where: { orgId: world.config.orgId } });
    expect(await world.consume()).toMatchObject({ events: 4, stored: 0, queued: 0 });
    // A replayed job.
    const [row] = await world.rows(lead.opportunity);
    const job = { id: "again", data: { kind: "salesforce_change", changeId: `${row?.id}` } };
    await createConversionHandler("meta", world.deps)(job as unknown as Job<unknown>);
    expect(await world.events(lead.id)).toHaveLength(1);
    expect(meta.requests).toHaveLength(1);
    expect(google.ingests).toHaveLength(2);
    expect(Number((await world.events(lead.id))[0]?.value)).toBe(100);
  });

  it("takes each change's own commit time, whatever order they arrive in", async () => {
    const lead = await world.converted();
    const won = world.stage(lead.opportunity, "Closed Won", { commitTimestamp: at("11:30:00") });
    const showed = world.stage(lead.opportunity, "Meeting Showed", {
      commitTimestamp: at("10:00:00"),
    });
    const earlier = world.stage(lead.opportunity, "Prospecting", {
      commitTimestamp: at("09:50:00"),
    });
    world.bus.publish(won, showed, earlier);
    await world.consume();
    await world.work();
    expect((await world.events(lead.id)).map((e) => [e.action, e.eventTime.toISOString()])).toEqual(
      [
        ["showed", "2026-11-30T10:00:00.000Z"],
        ["closed_won", "2026-11-30T11:30:00.000Z"],
      ],
    );
    // No reader answer for the amount: the event has no value, not a made-up one.
    expect((await world.events(lead.id))[1]?.value).toBeNull();
  });

  it("is sent under neutral names with a fixed value on a sensitive site", async () => {
    const lead = await world.converted("rehab");
    world.bus.publish(
      world.stage(lead.opportunity, "Closed Won", {
        fields: { StageName: "Closed Won", Amount: 99999 },
      }),
    );
    await world.consume();
    await world.work();
    const [event] = await world.events(lead.id);
    expect(event).toMatchObject({ action: "admit" });
    expect(Number(event?.value)).toBe(400);
    expect(meta.requests[0]?.data[0]?.event_name).toBe("stage_5");
    expect(world.reader.reads).toEqual([]);
  });

  it("is retried when the amount can't be read", async () => {
    const lead = await world.converted();
    world.reader.records.set(lead.opportunity, new Error("timed out"));
    world.bus.publish(world.stage(lead.opportunity, "Closed Won"));
    await world.consume();
    const [row] = (await world.rows(lead.opportunity)).slice(-1);
    const job = { id: "j", data: { kind: "salesforce_change", changeId: `${row?.id}` } };
    await expect(
      createConversionHandler("meta", world.deps)(job as unknown as Job<unknown>),
    ).rejects.toThrow(RetryableDeliveryError);
    expect(await world.events(lead.id)).toEqual([]);
    // And held for replay where Salesforce isn't set up at all.
    await expect(
      createConversionHandler("meta", { ...world.deps, salesforce: undefined })(
        job as unknown as Job<unknown>,
      ),
    ).rejects.toThrow(PermanentJobError);
  });
});

describe("the reconciliation (recon-2)", () => {
  it("explains a Salesforce conversion, and every other stage change, at the same hop", async () => {
    const lead = await world.converted();
    world.bus.publish(
      world.stage(lead.opportunity, "Closed Won", {
        fields: { StageName: "Closed Won", Amount: 100 },
        commitTimestamp: at("11:00:00"),
      }),
      // The same stage again, our own write, a stranger's, a stage that converts nothing, and a gap.
      world.stage(lead.opportunity, "Closed Won", { commitTimestamp: at("11:05:00") }),
      world.stage(lead.opportunity, "Meeting Showed", { commitUser: world.integration }),
      world.stage(lead.opportunity, "Meeting Showed", { commitUser: fakeId("005") }),
      world.stage(lead.opportunity, "Prospecting"),
      {
        entity: "Opportunity",
        recordIds: [lead.opportunity],
        changeType: "GAP_UPDATE",
        commitUser: world.sales,
      },
    );
    await world.consume();
    await world.work();
    const [site] = await prisma.lead.findMany({
      where: { id: lead.id },
      select: { siteId: true },
    });
    const run = (salesforce?: typeof world.config) =>
      reconcile(prisma, {
        from: "2026-11-29",
        to: "2026-11-29",
        now: new Date("2026-12-05T00:00:00Z"),
        scope: { siteIds: [site?.siteId as string] },
        pgBossSchema: schema.schema,
        salesforce,
        write: false,
      });
    const report = await run(world.config);
    const hop = report.rows
      .filter((r) => r.hop === "stage_events")
      .map((r) => [r.action, r.bucket, r.reason, r.count])
      .sort((a, b) => String(a).localeCompare(String(b)));
    expect(report.unaccounted.stage_events).toBeUndefined();
    expect(report.unexplained.filter((u) => u.hop === "stage_events")).toEqual([]);
    expect(hop).toEqual(
      [
        ["closed_won", "passed", "", 1],
        ["closed_won", "excluded_by_policy", "already_counted", 1],
        ["showed", "excluded_by_policy", "own_change", 1],
        ["showed", "excluded_by_policy", "not_a_sales_user", 1],
        // The Lead's creation and the opportunity's other stage: no rule for either.
        ["all", "excluded_by_policy", "no_rule_for_change", 2],
        ["all", "lost_or_pending", "salesforce_gap", 1],
      ].sort((a, b) => String(a).localeCompare(String(b))),
    );
    // `ops trace` walks the same changes: the conversion's through its checks, the others as missing.
    const traced = (salesforce?: typeof world.config) =>
      trace(prisma, {
        from: "2026-11-29",
        to: "2026-11-29",
        now: new Date("2026-12-05T00:00:00Z"),
        scope: { siteIds: [site?.siteId as string] },
        pgBossSchema: schema.schema,
        salesforce,
        sample: 100,
      });
    const { records } = await traced(world.config);
    const converted = records.find((r) => r.kind === "conversion" && r.destination === "meta");
    expect(converted?.checks.stage_met_filter).toEqual({
      verdict: "pass",
      detail: "Salesforce Opportunity StageName = Closed Won, by person",
    });
    expect(converted?.checks.offline_timestamp).toEqual({
      verdict: "pass",
      detail: "recorded and sent",
    });
    expect(converted?.checks.kept_in_crm.verdict).toBe("not_checked");
    const missing = records.filter(
      (r) => r.kind === "change_without_conversion" && r.destination === "meta",
    );
    expect(missing.every((r) => r.recordId.startsWith("sf:") && r.leadId === lead.id)).toBe(true);
    expect(
      missing.map((r) => [r.reconciliation, r.checks.stage_met_filter.verdict]).sort(),
    ).toEqual([
      ["stage_events: excluded_by_policy already_counted", "fail"],
      ["stage_events: excluded_by_policy not_a_sales_user", "fail"],
      ["stage_events: excluded_by_policy own_change", "fail"],
      ["stage_events: lost_or_pending salesforce_gap", "not_checked"],
    ]);
    // Without the settings the filter can't be checked, and isn't counted as passed.
    const unchecked = (await traced()).records.find((r) => r.kind === "conversion");
    expect(unchecked?.checks.stage_met_filter.verdict).toBe("not_checked");

    // Without the stage settings, a change nothing answered for is said to be unexplained.
    const blind = await run();
    expect(blind.unexplained.filter((u) => u.hop === "stage_events").map((u) => u.why)).toEqual(
      Array(2).fill(
        "a Salesforce change with no recorded reason (no Salesforce settings were given)",
      ),
    );
  });
});

describe("changes that don't count", () => {
  it("ignores our integration user, and a user who isn't listed", async () => {
    const lead = await world.converted();
    world.bus.publish(
      world.stage(lead.opportunity, "Closed Won", { commitUser: world.integration }),
      world.stage(lead.opportunity, "Closed Won", { commitUser: fakeId("005") }),
    );
    await world.consume();
    const results = await world.work();
    expect(results.map((r) => r.reason).sort()).toEqual([
      // Once each: one job a change.
      "not_a_sales_user",
      "own_change",
    ]);
    expect(await world.events(lead.id)).toEqual([]);
    expect(meta.requests).toEqual([]);
  });

  it("records a gap event and converts nothing, even after the re-read", async () => {
    const lead = await world.converted();
    world.bus.publish({
      entity: "Opportunity",
      recordIds: [lead.opportunity],
      changeType: "GAP_UPDATE",
      commitUser: world.sales,
    });
    expect(await world.consume()).toMatchObject({ stored: 1, gaps: 1, queued: 0 });
    world.reader.records.set(lead.opportunity, { StageName: "Closed Won", Amount: 10 });
    expect(await rereadSalesforceGaps(world.intake, world.reader)).toMatchObject({ done: 1 });
    expect(await world.work()).toEqual([]);
    expect((await world.rows(lead.opportunity)).at(-1)).toMatchObject({
      changeType: "GAP_UPDATE",
      rereadStatus: "done",
      rereadResult: { StageName: "Closed Won", Amount: 10 },
      conversionEventId: null,
    });
    expect(await world.events(lead.id)).toEqual([]);
  });
});

describe("several records and late links", () => {
  it("makes one conversion per record of a merged event", async () => {
    const first = await world.converted();
    const second = await world.converted();
    const unlinked = fakeId("006");
    world.bus.publish(world.stage([first.opportunity, second.opportunity, unlinked], "Closed Won"));
    expect(await world.consume()).toMatchObject({ events: 1, stored: 3, queued: 3 });
    await world.work();
    for (const lead of [first, second]) {
      expect(await world.events(lead.id)).toMatchObject([{ occurrenceKey: lead.opportunity }]);
    }
    expect((await world.rows(unlinked))[0]).toMatchObject({
      outcome: "not_linked",
      conversionEventId: null,
    });
    expect(meta.requests).toHaveLength(2);
  });

  it("converts a stage change that arrived before its opportunity was linked", async () => {
    const lead = await world.ourLead();
    const record = fakeId("00Q");
    const opportunity = fakeId("006");
    world.bus.publish(world.stage(opportunity, "Closed Won"));
    await world.consume();
    expect((await world.work()).map((r) => r.reason)).toEqual(["not_linked"]);
    // The lead record, then its conversion by a sales user: a later batch.
    world.bus.publish(
      {
        entity: "Lead",
        recordIds: [record],
        changeType: "CREATE",
        commitUser: world.integration,
        fields: { Email: lead.email },
      },
      {
        entity: "Lead",
        recordIds: [record],
        commitUser: world.sales,
        fields: {
          Status: "Closed - Converted",
          IsConverted: true,
          ConvertedOpportunityId: opportunity,
        },
      },
    );
    // The conversion itself, and the opportunity change that waited.
    expect(await world.consume()).toMatchObject({ stored: 2, queued: 2 });
    await world.work();
    expect((await world.events(lead.id)).map((e) => e.action).sort()).toEqual([
      "closed_won",
      "sql_accepted",
    ]);
  });

  it("queues a waiting change when a re-read makes the link", async () => {
    const lead = await world.ourLead();
    const record = fakeId("00Q");
    world.bus.publish(
      {
        entity: "Lead",
        recordIds: [record],
        commitUser: world.sales,
        fields: { Status: "Closed - Converted" },
      },
      { entity: "Lead", recordIds: [record], changeType: "GAP_UPDATE" },
    );
    await world.consume();
    await world.work();
    expect(await world.events(lead.id)).toEqual([]);
    world.reader.records.set(record, { Email: lead.email, Status: "Closed - Converted" });
    await rereadSalesforceGaps(world.intake, world.reader);
    await world.work();
    expect(await world.events(lead.id)).toMatchObject([{ action: "sql_accepted" }]);
  });
});

describe("the subscription", () => {
  it("resumes after the stored replay ID", async () => {
    const [first] = world.bus.publish(world.stage(fakeId("006"), "Prospecting"));
    await world.consume();
    world.bus.publish(world.stage(fakeId("006"), "Prospecting"));
    expect(await world.consume()).toMatchObject({ events: 1, stored: 1, queued: 0 });
    expect(world.bus.requests.map((r) => r.from.preset)).toEqual(["earliest", "custom"]);
    expect(world.bus.requests[1]?.from).toMatchObject({ replayId: first?.replayId });
  });

  it("says so when the stored replay ID is refused, and starts from the earliest event", async () => {
    world.bus.publish(world.stage(fakeId("006"), "Prospecting"));
    await world.consume();
    world.bus.publish(world.stage(fakeId("006"), "Prospecting"));
    world.bus.expire(1);
    expect(await world.consume()).toMatchObject({ stored: 1, replayRefused: true });
    expect(await readReplayCursor(prisma, world.config.orgId, ALL_CHANGES_TOPIC)).toMatchObject({
      refusedAt: NOW,
    });
    expect(world.logged.some((line) => String(line.msg).includes("may be lost"))).toBe(true);
  });

  it("stores nothing of a batch with an unreadable event, and doesn't move past it", async () => {
    const opportunity = fakeId("006");
    world.bus.publish(world.stage(opportunity, "Closed Won"), { raw: { not: "an event" } });
    await expect(world.consume()).rejects.toThrow(SalesforceContractError);
    expect(await world.rows(opportunity)).toEqual([]);
    expect(await readReplayCursor(prisma, world.config.orgId, ALL_CHANGES_TOPIC)).toBeNull();
  });
});

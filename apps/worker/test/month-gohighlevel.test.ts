import { loadEnv } from "@repo/core";
import { gohighlevelConfig, parseWebhook, registerOwnWrite } from "@repo/crm-gohighlevel";
import { type FixtureEvent, fakeId, webhookBody } from "@repo/crm-gohighlevel/testing";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { ingestGoHighLevelEvent } from "@repo/delivery";
import {
  formatReport,
  formatTrace,
  hopTotals,
  REASONS,
  type Report,
  reconcile,
  trace,
} from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SIMULATOR_SOURCE_ID, startWorld, type World } from "../src/scenario/world.ts";

/**
 * A seeded month (docs/adr/0018-gohighlevel.md) in which GoHighLevel also reports stages of the same leads:
 * HubSpot, Meta, Google and HighLevel's webhooks are all in-process fakes or fixtures, on local Postgres.
 * The reconciliation's unexplained gap must be 0.
 */
const DAYS = 30;
const DAY = 86_400_000;
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(today.getTime() - DAYS * DAY);
const date = (d: Date) => d.toISOString().slice(0, 10);

const locationId = fakeId();
const gohighlevel = {
  config: gohighlevelConfig({
    locationIds: locationId,
    salesPipelineIds: "sales",
    simulatedSalesPipelineIds: "sim",
    sqlStageIds: "stage-sql",
    showedStageIds: "stage-showed",
  }),
};

/** What happens to the n-th lead's opportunity. */
const KINDS = [
  "full_pipeline",
  "simulated",
  "automation_pipeline",
  "own_write",
  "open_stage",
  "no_stage_sent",
  "linked_late",
  "duplicate",
] as const;

let prisma: PrismaClient;
let world: World;
let report: Report;
let options: Parameters<typeof reconcile>[1];
const delivered = { events: 0, duplicates: 0 };

async function webhook(input: Omit<FixtureEvent, "locationId" | "at">) {
  const body = webhookBody({ locationId, at: world.clock.now, ...input });
  const parsed = parseWebhook(JSON.stringify(body));
  if (parsed.kind !== "event") throw new Error(`bad fixture: ${JSON.stringify(parsed)}`);
  const send = () =>
    ingestGoHighLevelEvent({ prisma, boss: world.boss, log: () => {} }, parsed.event);
  const result = await send();
  delivered.events++;
  return { result, again: send };
}

/** The day's new web-form leads of this world get a contact and an opportunity in HighLevel. */
async function salesDay(seen: Set<string>) {
  const leads = await prisma.lead.findMany({
    where: { siteId: { in: world.scope.siteIds }, source: "web_form", email: { not: null } },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    select: { id: true, email: true },
  });
  for (const lead of leads) {
    if (seen.has(lead.email as string)) continue;
    const kind = KINDS[seen.size % KINDS.length] as (typeof KINDS)[number];
    seen.add(lead.email as string);
    const contactId = fakeId();
    const opportunityId = fakeId();
    const pipelineId =
      kind === "simulated" ? "sim" : kind === "automation_pipeline" ? "automation" : "sales";
    const contact = () =>
      webhook({ type: "ContactCreate", id: contactId, fields: { email: lead.email } });
    const stage = (pipelineStageId: string | null) =>
      webhook({
        type: "OpportunityStageUpdate",
        id: opportunityId,
        fields: { contactId, pipelineId, pipelineStageId, status: "open" },
      });

    if (kind !== "linked_late") await contact();
    if (kind === "own_write") {
      await registerOwnWrite(
        prisma,
        { locationId, opportunityId, field: "stage", value: "stage-sql" },
        world.clock.now,
      );
    }
    if (kind === "open_stage") await stage("stage-new");
    else if (kind === "no_stage_sent") await stage(null);
    else {
      const sql = await stage("stage-sql");
      if (kind === "duplicate") {
        expect(await sql.again()).toEqual({ stored: false, queued: 0 });
        delivered.duplicates++;
      }
    }
    // A linked-late contact's first stage waits, unlinked, until its contact event comes.
    if (kind === "linked_late") {
      await world.drain();
      await contact();
    }
    if (kind === "full_pipeline" || kind === "simulated") {
      await stage("stage-showed");
      await webhook({
        type: "OpportunityStatusUpdate",
        id: opportunityId,
        fields: { contactId, pipelineId, status: "won", monetaryValue: 1200 },
      });
    }
  }
}

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  world = await startWorld({
    prisma,
    connectionString: loadEnv(["databaseDirect"]).DIRECT_URL,
    seed: 18,
    firstDay,
    gohighlevel,
  });
  const seen = new Set<string>();
  for (let day = 0; day < DAYS; day++) {
    await world.runDay({ platformTrouble: true });
    await salesDay(seen);
    await world.drain();
  }
  options = {
    from: date(firstDay),
    to: date(new Date(today.getTime() - DAY)),
    now: world.clock.now,
    scope: world.scope,
    pgBossSchema: world.schema,
    showedStageIds: world.showedStageIds,
    gohighlevel: gohighlevel.config,
  };
  report = await reconcile(prisma, options);
  if (process.env.TEST_REPORT_FILE) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      process.env.TEST_REPORT_FILE,
      `${formatReport(report)}\nHighLevel: ${JSON.stringify(delivered)}\n`,
    );
  }
}, 600_000);

afterAll(async () => {
  await world?.close();
  await prisma?.$disconnect();
});

const inScope = () => ({ lead: { siteId: { in: world.scope.siteIds } } });
const opportunityEvents = () => ({ ...inScope(), eventType: { startsWith: "Opportunity" } });

describe("a seeded month with GoHighLevel changes", () => {
  it("has no unexplained gap", () => {
    expect(report.unexplained).toEqual([]);
    expect(report.unaccounted).toEqual({});
    expect(report.unexplainedGap).toBe(0);
    expect(report.ruleVersions).toEqual({ reconciliation: "recon-4", routing: "routing-4" });
  });

  it("counts every HighLevel change beside HubSpot's", async () => {
    const ghl = await prisma.goHighLevelEvent.count({ where: opportunityEvents() });
    const hubspot = await prisma.crmEvent.count({ where: { portalId: world.portalId } });
    expect(ghl).toBeGreaterThan(50);
    const total = hopTotals(report).find((t) => t.hop === "stage_events");
    expect(total?.total).toBe(hubspot + ghl);
  });

  it("made conversions, once each, and says why the rest made none", async () => {
    const outcomes = await prisma.goHighLevelEvent.groupBy({
      by: ["outcome"],
      where: opportunityEvents(),
      _count: { _all: true },
    });
    expect(outcomes.map((o) => o.outcome).sort()).toEqual([
      "converted",
      "field_missing",
      "no_stage_change",
      "not_a_sales_pipeline",
      "own_change",
    ]);
    const made = await prisma.conversionEvent.findMany({
      where: { ...inScope(), gohighlevelEvents: { some: {} } },
      include: { deliveryStatuses: true },
    });
    expect(made.length).toBeGreaterThan(20);
    expect(new Set(made.map((e) => e.recordedBy))).toContain("simulated_sales");
    // One ledger row per destination, never two.
    for (const event of made) expect(event.deliveryStatuses).toHaveLength(4);
    const stageRows = report.rows.filter((r) => r.hop === "stage_events");
    for (const reason of [
      "own_change",
      "not_a_sales_pipeline",
      "no_rule_for_change",
      "gohighlevel_field_missing",
    ]) {
      expect(stageRows.map((r) => r.reason)).toContain(reason);
      expect(REASONS[reason], reason).toBeDefined();
    }
  });

  it("has no unexplained gap for any single click date either", async () => {
    for (let day = 0; day < DAYS; day++) {
      const one = date(new Date(firstDay.getTime() + day * DAY));
      const daily = await reconcile(prisma, { ...options, from: one, to: one, write: false });
      expect(daily.unexplained, one).toEqual([]);
      expect(daily.unaccounted, one).toEqual({});
    }
  });

  it("traces HighLevel records through the seven checks", async () => {
    const all = await trace(prisma, {
      ...options,
      sample: 100_000,
      simulatorSourceIds: new Map([[world.portalId.toString(), [SIMULATOR_SOURCE_ID]]]),
    });
    const stages = all.records.map((r) => r.checks.stage_met_filter);
    const fromHighLevel = all.records.filter((r) =>
      r.checks.stage_met_filter.detail.startsWith("GoHighLevel "),
    );
    expect(fromHighLevel.length).toBeGreaterThan(20);
    for (const record of fromHighLevel) {
      expect(record.checks.stage_met_filter.verdict).toBe("pass");
      expect(record.checks.offline_timestamp.verdict).toBe("pass");
    }
    expect(stages.length).toBe(all.records.length);
    expect(all.records.filter((r) => r.checks.appears_once.verdict === "fail")).toEqual([]);
    const missing = all.records.find((r) => r.recordId.startsWith("ghl:"));
    expect(missing).toMatchObject({
      kind: "change_without_conversion",
      firstBroken: expect.any(String),
    });
    const text = formatTrace({
      ...all,
      records: [missing, ...fromHighLevel.slice(0, 5)].flatMap((r) => (r ? [r] : [])),
    });
    expect(text).not.toMatch(/@example\.com|synthetic-gclid/);
    if (process.env.TEST_TRACE_FILE) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(process.env.TEST_TRACE_FILE, text);
    }
  }, 120_000);

  it("reports a HighLevel change whose job vanished", async () => {
    const row = await prisma.goHighLevelEvent.findFirstOrThrow({
      where: { ...opportunityEvents(), outcome: "converted" },
    });
    const orphan = await prisma.goHighLevelEvent.create({
      data: {
        dedupeKey: `ghl1:${row.dedupeKey.slice(5).split("").reverse().join("")}`,
        locationId,
        webhookId: "lost",
        eventType: "OpportunityStageUpdate",
        objectId: "lost",
        contactId: row.contactId,
        pipelineId: "sales",
        pipelineStageId: "stage-sql",
        status: "open",
        occurredAt: new Date(today.getTime() - 3 * DAY),
        leadId: row.leadId,
      },
    });
    const again = await reconcile(prisma, { ...options, write: false });
    expect(again.unexplained).toMatchObject([
      { hop: "stage_events", recordId: `ghl:${orphan.id}` },
    ]);
  });
});

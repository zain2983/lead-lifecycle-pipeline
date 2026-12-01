import { createHash } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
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
 * PLAN Phase 13, "done when": a seeded month reconciles with unexplained gap = 0 on local Postgres with mock
 * destinations. HubSpot, Meta and Google are in-process fakes; nothing leaves the machine.
 */
const DAYS = 30;
const DAY = 86_400_000;
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(today.getTime() - DAYS * DAY);
const date = (d: Date) => d.toISOString().slice(0, 10);

let prisma: PrismaClient;
let world: World;
let report: Report;
let options: Parameters<typeof reconcile>[1];

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  world = await startWorld({
    prisma,
    connectionString: loadEnv(["databaseDirect"]).DIRECT_URL,
    seed: 42,
    firstDay,
  });
  for (let day = 0; day < DAYS; day++) {
    // One contact write and one website conversion fail every retry, near the end of the month.
    if (day === 25) world.breakNext("upsert");
    if (day === 27) world.breakNext("delivery");
    await world.runDay({ platformTrouble: true });
  }
  options = {
    from: date(firstDay),
    to: date(new Date(today.getTime() - DAY)),
    now: world.clock.now,
    scope: world.scope,
    pgBossSchema: world.schema,
    showedStageIds: world.showedStageIds,
  };
  report = await reconcile(prisma, options);
  if (process.env.TEST_REPORT_FILE) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      process.env.TEST_REPORT_FILE,
      `${formatReport(report)}\nSimulated: ${JSON.stringify(world.injected)}\n`,
    );
  }
}, 600_000);

afterAll(async () => {
  await world?.close();
  await prisma?.$disconnect();
});

describe("a seeded month", () => {
  it("has no unexplained gap", () => {
    expect(report.unexplained).toEqual([]);
    expect(report.unaccounted).toEqual({});
    expect(report.unexplainedGap).toBe(0);
  });

  it("accounts for every record at every hop", async () => {
    const totals = hopTotals(report);
    for (const t of totals) expect(t.total).toBe(t.passed + t.excluded + t.lost + t.unexplained);
    const total = (hop: string, destination = "all") =>
      totals.find((t) => t.hop === hop && t.destination === destination);
    const inScope = { siteId: { in: world.scope.siteIds } };
    expect(total("sessions")?.total).toBe(
      await prisma.attributionSession.count({ where: inScope }),
    );
    expect(total("leads")?.total).toBe(await prisma.lead.count({ where: inScope }));
    expect(total("stage_events")?.total).toBe(
      await prisma.crmEvent.count({ where: { portalId: world.portalId } }),
    );
    const events = await prisma.conversionEvent.count({ where: { lead: inScope } });
    for (const destination of ["google", "meta", "microsoft", "tiktok"]) {
      expect(total("conversion_events", destination)?.total).toBe(events);
      // The chain holds: what passed one delivery hop is exactly what reaches the next. A hop nothing
      // reached has no total.
      expect(total("sent", destination)?.total ?? 0).toBe(
        total("conversion_events", destination)?.passed,
      );
      expect(total("platform_status", destination)?.total ?? 0).toBe(
        total("sent", destination)?.passed ?? 0,
      );
    }
  });

  it("shows both kinds of gap, each with a described reason", () => {
    const gaps = report.rows.filter((r) => r.bucket !== "passed");
    const excluded = new Set(
      gaps.filter((r) => r.bucket === "excluded_by_policy").map((r) => r.reason),
    );
    for (const reason of [
      "no_click_id",
      "no_own_click_id",
      "consent_denied",
      "consent_unspecified",
      "sensitive_website_event",
      "repeat_submission",
    ]) {
      expect(excluded).toContain(reason);
    }
    const missing = new Set(
      gaps.filter((r) => r.bucket === "lost_or_pending").map((r) => r.reason.split(":")[0]),
    );
    for (const reason of ["contact_upsert_dead_lettered", "dead_lettered", "rejected"]) {
      expect(missing).toContain(reason);
    }
    for (const row of gaps) {
      expect(REASONS[row.reason.split(":")[0] as string], row.reason).toBeDefined();
      if (row.bucket === "excluded_by_policy") expect(row.ruleVersion).toBeTruthy();
    }
    expect(report.rows.some((r) => r.immature)).toBe(true);
    expect(report.rows.some((r) => !r.immature)).toBe(true);
  });

  it("has no unexplained gap for any single click date either", async () => {
    // A narrow range meets records whose lead, click or follow-up lies outside it.
    for (let day = 0; day < DAYS; day++) {
      const one = date(new Date(firstDay.getTime() + day * DAY));
      const daily = await reconcile(prisma, { ...options, from: one, to: one, write: false });
      expect(daily.unexplained, one).toEqual([]);
      expect(daily.unaccounted, one).toEqual({});
    }
  });

  it("stores the run and its rows", async () => {
    const run = await prisma.reconciliationRun.findUniqueOrThrow({
      where: { id: report.runId as string },
      include: { rows: true },
    });
    expect(run).toMatchObject({ status: "completed", unexplainedGap: 0, ruleVersion: "recon-4" });
    expect(run.rows.length).toBe(report.rows.length);
    expect(run.rows.reduce((n, r) => n + r.count, 0)).toBe(
      report.rows.reduce((n, r) => n + r.count, 0),
    );
  });

  it("reports match quality and lag", () => {
    const meta = report.coverage.find((c) => c.destination === "meta");
    const google = report.coverage.find((c) => c.destination === "google");
    expect(meta?.sent).toBeGreaterThan(0);
    expect(meta?.withFbc).toBe(meta?.sent);
    // The sensitive site sends fbc alone, so email coverage is below 100%.
    expect(meta?.withEmail).toBeGreaterThan(0);
    expect(meta?.withEmail).toBeLessThan(meta?.sent ?? 0);
    expect(google).toMatchObject({ withClickId: google?.sent, withEmailOrPhone: 0 });
    const sql = report.lags.find((l) => l.action === "sql_accepted");
    expect(sql?.leadToStage.medianHours).toBeGreaterThan(0);
    expect(report.agentRuns.withoutAgentRun).toBe(report.agentRuns.leads);
  });

  it("traces a stratified sample and names the first broken handoff", async () => {
    const result = await trace(prisma, {
      ...options,
      sample: 10,
      simulatorSourceIds: new Map([[world.portalId.toString(), [SIMULATOR_SOURCE_ID]]]),
      readCrm: world.readCrm,
    });
    expect(result.records).toHaveLength(10);
    expect(new Set(result.records.map((r) => r.stratum))).toEqual(
      new Set(["accepted_recent", "accepted_old", "missing_recent", "missing_old"]),
    );
    for (const record of result.records.filter((r) => r.stratum.startsWith("accepted"))) {
      // An accepted record passed every check that could be made.
      expect(record, JSON.stringify(record.checks)).toMatchObject({ firstBroken: null });
      expect(record.checks.click_captured.verdict).toBe("pass");
      expect(record.checks.consent.verdict).toBe("pass");
      expect(record.checks.offline_timestamp.verdict).toBe("pass");
    }
    const missing = result.records.filter((r) => r.stratum.startsWith("missing"));
    expect(missing.some((r) => r.firstBroken !== null)).toBe(true);
    const text = formatTrace(result);
    expect(text).not.toMatch(/@example\.com|synthetic-gclid/);
    if (process.env.TEST_TRACE_FILE) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(process.env.TEST_TRACE_FILE, text);
    }
  });

  it("shows every record once per person, repeat submissions included (R10)", async () => {
    const all = await trace(prisma, {
      ...options,
      sample: 100_000,
      simulatorSourceIds: new Map([[world.portalId.toString(), [SIMULATOR_SOURCE_ID]]]),
    });
    const repeats = report.rows.filter(
      (r) => r.hop === "conversion_events" && r.reason === "repeat_submission",
    );
    expect(repeats.length).toBeGreaterThan(0);
    expect(all.records.length).toBeGreaterThan(200);
    expect(all.records.filter((r) => r.checks.appears_once.verdict === "fail")).toEqual([]);
  }, 120_000);

  it("reports a record nothing explains, instead of putting it in a bucket", async () => {
    // A sales stage change that arrives with no queued job: the intake lost it.
    const lead = await prisma.lead.findFirstOrThrow({
      where: { siteId: world.sites.saas.id, hubspotContactId: { not: null } },
    });
    const orphan = await prisma.crmEvent.create({
      data: {
        dedupeKey: `v1:${createHash("sha256").update(`orphan:${world.tag}`).digest("hex")}`,
        portalId: world.portalId,
        subscriptionId: 1n,
        subscriptionType: "contact.propertyChange",
        objectId: lead.hubspotContactId as bigint,
        propertyName: "lifecyclestage",
        propertyValue: "salesqualifiedlead",
        eventId: 999_999n,
        occurredAt: new Date(today.getTime() - 3 * DAY),
        changeSource: "CRM_UI",
        attemptNumber: 0,
        rawPayload: {},
        leadId: lead.id,
      },
    });
    const again = await reconcile(prisma, { ...options, write: false });
    expect(again.unexplainedGap).toBe(1);
    expect(again.unexplained).toMatchObject([
      { hop: "stage_events", recordId: orphan.id.toString() },
    ]);
  });

  it("reports a waiting delivery whose job has vanished", async () => {
    const waiting = await prisma.deliveryStatus.findFirst({
      where: {
        state: { in: ["pending", "unknown"] },
        conversionEvent: { lead: { siteId: { in: world.scope.siteIds } } },
      },
    });
    const events = await prisma.conversionEvent.findMany({
      where: { lead: { siteId: { in: world.scope.siteIds } } },
      select: { id: true },
      take: 1,
    });
    expect(events.length).toBe(1);
    await world.boss.deleteAllJobs();
    const bare = await reconcile(prisma, { ...options, write: false });
    // Without the queue, nothing explains a pending row or an unfinished upsert.
    if (waiting?.state === "pending") expect(bare.unexplainedGap).toBeGreaterThan(1);
    else expect(bare.unexplainedGap).toBeGreaterThanOrEqual(1);
  });
});

import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { hopTotals, type Report, reconcile, trace } from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SIMULATOR_SOURCE_ID, startWorld, type World } from "../src/scenario/world.ts";

/**
 * A seeded month with all four destinations configured (ADR 0016): every record of each is accounted for.
 * Every platform is an in-process fake; nothing leaves the machine.
 */
const DAYS = 30;
const DAY = 86_400_000;
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(today.getTime() - DAYS * DAY);
const date = (d: Date) => d.toISOString().slice(0, 10);
const DESTINATIONS = ["google", "meta", "microsoft", "tiktok"] as const;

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
    moreDestinations: true,
  });
  for (let day = 0; day < DAYS; day++) {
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
    const { formatReport } = await import("@repo/reconciliation");
    writeFileSync(process.env.TEST_REPORT_FILE, formatReport(report));
  }
}, 600_000);

afterAll(async () => {
  await world?.close();
  await prisma?.$disconnect();
});

describe("a seeded month with Microsoft and TikTok", () => {
  it("has no unexplained gap", () => {
    expect(report.unexplained).toEqual([]);
    expect(report.unaccounted).toEqual({});
    expect(report.unexplainedGap).toBe(0);
  });

  it("counts every conversion at each of the four destinations", async () => {
    const totals = hopTotals(report);
    const events = await prisma.conversionEvent.count({
      where: { lead: { siteId: { in: world.scope.siteIds } } },
    });
    for (const destination of DESTINATIONS) {
      const total = (hop: string) =>
        totals.find((t) => t.hop === hop && t.destination === destination);
      expect(total("conversion_events")?.total, destination).toBe(events);
      expect(total("sent")?.total).toBe(total("conversion_events")?.passed);
      expect(total("platform_status")?.total).toBe(total("sent")?.passed);
      expect(total("platform_status")?.passed, destination).toBeGreaterThan(0);
    }
  });

  it("names why each new destination didn't get a conversion", () => {
    const reasons = (destination: string) =>
      new Set(
        report.rows
          .filter((r) => r.destination === destination && r.bucket === "excluded_by_policy")
          .map((r) => r.reason),
      );
    for (const reason of ["no_own_click_id", "consent_denied", "gpc_opt_out"]) {
      expect(reasons("microsoft")).toContain(reason);
    }
    for (const reason of ["crm_stage_unsupported", "sensitive_website_event"]) {
      expect(reasons("tiktok")).toContain(reason);
    }
    expect(report.rows.some((r) => r.reason === "destination_not_configured")).toBe(false);
  });

  it("sends the sensitive site nothing to TikTok, and no health word to Microsoft", async () => {
    const attempts = await prisma.deliveryAttempt.findMany({
      where: { conversionEvent: { lead: { siteId: world.sites.rehab.id } } },
    });
    expect(attempts.filter((a) => a.destination === "tiktok")).toEqual([]);
    const microsoft = attempts.filter((a) => a.destination === "microsoft");
    expect(microsoft.length).toBeGreaterThan(0);
    for (const attempt of microsoft) {
      expect(JSON.stringify(attempt.requestRedacted)).toMatch(/synthetic_stage_\d/);
      expect(JSON.stringify(attempt.requestRedacted)).not.toMatch(
        /rehab|admit|verif|qualified|email|phone/i,
      );
    }
    // Nothing the fake received from either site holds a user value.
    for (const request of world.microsoft?.requests ?? []) {
      expect(JSON.stringify(request.rows)).not.toMatch(/@|HashedEmail|HashedPhone/);
    }
  });

  it("keeps one copy of each conversion at each platform", async () => {
    for (const [destination, fake] of [
      ["microsoft", world.microsoft],
      ["tiktok", world.tiktok],
    ] as const) {
      const accepted = await prisma.deliveryStatus.count({
        where: {
          destination,
          state: "accepted",
          conversionEvent: { lead: { siteId: { in: world.scope.siteIds } } },
        },
      });
      expect(fake?.stored.size, destination).toBeGreaterThanOrEqual(accepted);
      expect(accepted).toBeGreaterThan(0);
    }
  });

  it("traces the new destinations' accepted records through every check", async () => {
    const all = await trace(prisma, {
      ...options,
      sample: 100_000,
      simulatorSourceIds: new Map([[world.portalId.toString(), [SIMULATOR_SOURCE_ID]]]),
      readCrm: world.readCrm,
    });
    for (const destination of ["microsoft", "tiktok"]) {
      const accepted = all.records.filter(
        (r) => r.destination === destination && r.stratum.startsWith("accepted"),
      );
      expect(accepted.length).toBeGreaterThan(0);
      expect(accepted.filter((r) => r.firstBroken !== null)).toEqual([]);
    }
  }, 120_000);
});

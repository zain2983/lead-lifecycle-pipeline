import { loadEnv, MEASUREMENT, PLATFORM_MEASUREMENT } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { formatMeasurement, type MeasurementReport, measurementReport } from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseMeasurementArgs } from "../src/ops/measurement.ts";
import { startWorld, type World } from "../src/scenario/world.ts";

/**
 * Brief "measurement layer": the measurement check on a seeded month (ADR 0021). Every platform is an
 * in-process fake; nothing leaves the machine.
 */
const DAYS = 30;
const DAY = 86_400_000;
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(today.getTime() - DAYS * DAY);
const to = new Date(today.getTime() - DAY).toISOString().slice(0, 10);

let prisma: PrismaClient;
let world: World;
let report: MeasurementReport;
let before: number[];

const inScope = () => ({ lead: { siteId: { in: world.scope.siteIds } } });
const ledgerSize = () =>
  Promise.all([
    prisma.conversionEvent.count({ where: inScope() }),
    prisma.deliveryAttempt.count({ where: { conversionEvent: inScope() } }),
    prisma.deliveryStatus.count({ where: { conversionEvent: inScope() } }),
  ]);
// reconciliation_run has no site, and month.test.ts stores runs in the same database at the same time, so
// its row count can't show what this check wrote. The check's own writes are recorded instead.
const WRITES = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
]);

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  world = await startWorld({
    prisma,
    connectionString: loadEnv(["databaseDirect"]).DIRECT_URL,
    seed: 42,
    firstDay,
    moreDestinations: true,
  });
  for (let day = 0; day < DAYS; day++) await world.runDay({ platformTrouble: true });
  before = await ledgerSize();
  report = await measurementReport(prisma, {
    to,
    days: DAYS,
    now: world.clock.now,
    siteIds: world.scope.siteIds,
  });
  if (process.env.TEST_MEASUREMENT_FILE) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(process.env.TEST_MEASUREMENT_FILE, formatMeasurement(report));
  }
}, 600_000);

afterAll(async () => {
  await world?.close();
  await prisma?.$disconnect();
});

describe("the measurement check on a seeded month", () => {
  it("writes nothing", async () => {
    expect(await ledgerSize()).toEqual(before);
    const writes: string[] = [];
    const recording = prisma.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            if (WRITES.has(operation)) writes.push(`${model}.${operation}`);
            return query(args);
          },
        },
      },
    });
    await measurementReport(recording as unknown as PrismaClient, {
      to,
      days: DAYS,
      now: world.clock.now,
      siteIds: world.scope.siteIds,
    });
    expect(writes).toEqual([]);
  });

  it("agrees with the ledger on what was accepted", async () => {
    for (const row of report.rows) {
      const accepted = await prisma.deliveryStatus.count({
        where: {
          destination: row.destination,
          state: "accepted",
          conversionEvent: {
            ...inScope(),
            action: row.action,
            eventTime: { gte: firstDay, lt: today },
          },
        },
      });
      expect(row.accepted, `${row.destination} ${row.action}`).toBe(accepted);
    }
    expect(report.rows.some((r) => r.accepted > 0)).toBe(true);
  });

  it("finds every sent value as configured: the pipeline sends what the plan says", () => {
    const checked = report.rows.reduce((n, r) => n + r.values.checked, 0);
    expect(checked).toBeGreaterThan(0);
    expect(report.rows.filter((r) => Object.keys(r.values.problems).length > 0)).toEqual([]);
  });

  it("flags primary actions that are too few, exactly when they are below the guidance", () => {
    const primaries = report.rows.filter((r) => r.role === "primary" && r.sent > 0);
    expect(primaries.length).toBeGreaterThan(0);
    for (const row of primaries) {
      const needed = PLATFORM_MEASUREMENT[row.destination].volume.conversions;
      expect(row.flags.some((f) => f.code === "too_few_to_optimise")).toBe(
        row.volume.count < needed,
      );
    }
    expect(primaries.some((r) => !r.volume.met)).toBe(true);
  });

  it("sends nothing the plan marks as never sent", () => {
    const never = report.rows.filter((r) => !MEASUREMENT[r.destination][r.action].sent);
    expect(never.length).toBeGreaterThan(0);
    expect(never.filter((r) => r.sent > 0 || r.flags.length > 0)).toEqual([]);
  });

  it("measures lateness and match quality beside each action", () => {
    const sent = report.rows.filter((r) => r.sent > 0);
    expect(sent.some((r) => r.late.measured > 0)).toBe(true);
    for (const row of sent) {
      expect(row.coverage).toMatchObject({ destination: row.destination, sent: row.sent });
      expect(row.late.late).toBeLessThanOrEqual(row.late.measured);
    }
    // Google is never sent an email or a phone number (ADR 0004).
    expect(
      sent.filter((r) => r.destination === "google" && r.coverage.withEmailOrPhone > 0),
    ).toEqual([]);
  });

  it("parses its arguments and refuses bad ones", () => {
    expect(parseMeasurementArgs(["--days", "30"])).toMatchObject({ days: 30, json: false });
    expect(parseMeasurementArgs([])).toMatchObject({ days: 30 });
    for (const bad of [["--days", "0"], ["--to", "yesterday"], ["--drill", "x"], ["--nope"]]) {
      expect(() => parseMeasurementArgs(bad), bad.join(" ")).toThrow();
    }
  });
});

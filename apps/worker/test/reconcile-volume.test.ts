import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { reconcile } from "@repo/reconciliation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Real Postgres. More records than one statement takes parameters (32,767): the 50,000-event load run made
 * `ops reconcile` fail with Prisma's P2029 (docs/evidence/phase-14/load.md). Its rows are in 2004, later than any clock the
 * retention tests set, so theirs never delete them.
 */
const VISITS = 33_000;
const AT = new Date("2004-03-02T10:00:00Z");
let prisma: PrismaClient;
let siteId: string;

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const key = `volume-${randomUUID().slice(0, 8)}`;
  siteId = (
    await prisma.site.create({
      data: { key, name: key, domain: `${key}.example.com`, vertical: "b2b_saas", timeZone: "UTC" },
    })
  ).id;
  for (let done = 0; done < VISITS; done += 5_000) {
    await prisma.attributionSession.createMany({
      data: Array.from({ length: Math.min(5_000, VISITS - done) }, () => ({
        siteId,
        firstSeenAt: AT,
        lastSeenAt: AT,
      })),
    });
  }
}, 60_000);
afterAll(async () => {
  await prisma?.attributionSession.deleteMany({ where: { siteId } });
  await prisma?.$disconnect();
}, 60_000);

describe("a reconciliation larger than one statement", () => {
  it("counts every visit", async () => {
    const report = await reconcile(prisma, {
      from: "2004-03-02",
      to: "2004-03-02",
      scope: { siteIds: [siteId] },
      write: false,
    });
    expect(report.unexplainedGap).toBe(0);
    expect(report.rows.reduce((sum, row) => sum + row.count, 0)).toBe(VISITS);
  }, 60_000);
});

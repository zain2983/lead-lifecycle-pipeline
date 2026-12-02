import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { ensureQueues, HUBSPOT_UPSERT_QUEUE } from "@repo/queue";
import { createIsolatedSchema } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { erase, parseEraseArgs } from "../src/ops/erase.ts";
import { retention } from "../src/ops/retention.ts";

/**
 * Real Postgres. The retention test lives in the year 2000, so its cutoffs reach only its own rows in the
 * shared test database.
 */
/**
 * The visit cap counts every visit in the database, so a suite that holds many (reconcile-volume.test.ts adds
 * 33,000, and leaves them if it is killed) could push this file's rows over it. These runs test the age rules,
 * so they set a cap nothing reaches; the cap itself is tested below, in 1990, ahead of every other row.
 */
const NO_CAP = 1_000_000_000;
let prisma: PrismaClient;
let siteId: string;
const portalId = BigInt(700_000_000_000 + randomInt(1_000_000_000));

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const key = `retention-${randomUUID().slice(0, 8)}`;
  siteId = (
    await prisma.site.create({
      data: {
        key,
        name: key,
        domain: `${key}.example.com`,
        vertical: "b2b_saas",
        timeZone: "UTC",
      },
    })
  ).id;
});
afterAll(async () => {
  await prisma?.$disconnect();
});

async function lead(at: string, email: string, contactId?: bigint) {
  const sessionId = randomUUID();
  await prisma.attributionSession.create({
    data: {
      id: sessionId,
      siteId,
      firstSeenAt: new Date(at),
      lastSeenAt: new Date(at),
      gclid: "synthetic-gclid-retention",
    },
  });
  const row = await prisma.lead.create({
    data: {
      siteId,
      sessionId,
      source: "web_form",
      browserEventId: randomUUID(),
      email,
      firstName: "Synthetic",
      submission: { gclid: "synthetic-gclid-retention" },
      submittedAt: new Date(at),
      submittedTimeZone: "UTC",
      submittedAtLocal: at,
      hubspotTargetPortalId: portalId,
      ...(contactId ? { hubspotPortalId: portalId, hubspotContactId: contactId } : {}),
    },
  });
  await prisma.identifier.create({
    data: { leadId: row.id, type: "email", normalizedFor: "meta", sha256: "a".repeat(64) },
  });
  return { ...row, sessionId };
}

const read = (id: string) =>
  prisma.lead.findUniqueOrThrow({ where: { id }, include: { identifiers: true } });
const email = () => `erase.${randomUUID().slice(0, 8)}@example.com`;

describe("erasure", () => {
  it("erases every lead of the person, from either kind of lead, and keeps the rows", async () => {
    const person = email();
    const holder = await lead("2026-11-20T10:00:00Z", person, BigInt(randomInt(1, 1e9)));
    const repeat = await lead("2026-11-21T10:00:00Z", person);
    const other = await lead("2026-11-21T10:00:00Z", email());

    const dry = await erase(prisma, { leadId: repeat.id }, false);
    expect(new Set(dry.leadIds)).toEqual(new Set([holder.id, repeat.id]));
    expect((await read(holder.id)).email).toBe(person);

    await erase(prisma, { leadId: repeat.id }, true);
    for (const { id, sessionId } of [holder, repeat]) {
      expect(await read(id)).toMatchObject({ email: null, submission: null, identifiers: [] });
      const session = await prisma.attributionSession.findUnique({ where: { id: sessionId } });
      expect(session).toMatchObject({ gclid: null });
    }
    expect((await read(other.id)).email).not.toBeNull();
    // Running it again changes nothing.
    expect((await erase(prisma, { leadId: repeat.id }, true)).leadIds).toContain(repeat.id);
  });

  it("erases a person with no HubSpot contact", async () => {
    const alone = await lead("2026-11-22T10:00:00Z", email());
    await erase(prisma, { leadId: alone.id }, true);
    expect(await read(alone.id)).toMatchObject({ email: null, firstName: null, identifiers: [] });
  });

  it("takes one lead, or one portal and contact", () => {
    expect(parseEraseArgs(["--portal", "1", "--contact", "2"])).toMatchObject({ apply: false });
    expect(() => parseEraseArgs(["--portal", "1"])).toThrow(/usage/);
    expect(() => parseEraseArgs(["--lead", "x", "--apply"])).toThrow(/usage/);
  });
});

describe("retention", () => {
  const now = new Date("2002-01-01T00:00:00Z");

  it("counts first, deletes only with apply, and keeps a person with a newer lead", async () => {
    const old = await lead("1999-01-01T00:00:00Z", email());
    const returning = email();
    const first = await lead("1999-01-02T00:00:00Z", returning);
    await lead("2001-12-01T00:00:00Z", returning);
    const visit = await prisma.attributionSession.create({
      data: {
        siteId,
        firstSeenAt: new Date("2000-01-01T00:00:00Z"),
        lastSeenAt: new Date("2000-01-01T00:00:00Z"),
      },
    });
    const source = `retention-${randomUUID()}`;
    for (const createdAt of ["2000-01-01T00:00:00Z", "2000-01-02T00:00:00Z"]) {
      await prisma.heartbeat.create({ data: { source, createdAt: new Date(createdAt) } });
    }

    const dry = await retention(prisma, { apply: false, now, maxVisitsWithoutLead: NO_CAP });
    expect(dry.visitsWithoutLead).toBeGreaterThanOrEqual(1);
    expect(dry.leadPersonalData).toBeGreaterThanOrEqual(1);
    expect((await read(old.id)).email).not.toBeNull();

    await retention(prisma, { apply: true, now, maxVisitsWithoutLead: NO_CAP });
    expect((await read(old.id)).email).toBeNull();
    expect((await read(first.id)).email).toBe(returning);
    expect(await prisma.attributionSession.findUnique({ where: { id: visit.id } })).toBeNull();
    // A visit that became a lead stays, and so does the newest heartbeat of a source.
    expect(
      await prisma.attributionSession.findUnique({ where: { id: first.sessionId } }),
    ).not.toBeNull();
    expect(await prisma.heartbeat.count({ where: { source } })).toBe(1);
  });
});

describe("retention of what grows with traffic", () => {
  const now = new Date("2003-01-01T00:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);

  async function visit(days: number, gclid?: string) {
    const { id } = await prisma.attributionSession.create({
      data: { siteId, firstSeenAt: ago(days), lastSeenAt: ago(days), gclid: gclid ?? null },
    });
    await prisma.consentRecord.create({
      data: {
        sessionId: id,
        adStorage: "granted",
        analyticsStorage: "granted",
        adUserData: "granted",
        adPersonalization: "granted",
        gpc: false,
        source: "banner",
        recordedAt: ago(days),
      },
    });
    return id;
  }
  const kept = async (id: string) => ({
    visit: (await prisma.attributionSession.count({ where: { id } })) === 1,
    consent: await prisma.consentRecord.count({ where: { sessionId: id } }),
  });

  it("keeps a clicked visit longer, and a deleted visit takes its banner row", async () => {
    const old = await visit(40);
    const clicked = await visit(40, "synthetic-gclid-retention");
    const stale = await visit(100, "synthetic-gclid-retention");
    const fresh = await visit(10);
    // Microsoft's and TikTok's click IDs keep a visit as long as Google's and Meta's.
    const others = await Promise.all(
      [{ msclkid: "synthetic-msclkid-retention" }, { ttclid: "synthetic-ttclid-retention" }].map(
        (click) =>
          prisma.attributionSession.create({
            data: { siteId, firstSeenAt: ago(40), lastSeenAt: ago(40), ...click },
          }),
      ),
    );

    const dry = await retention(prisma, { apply: false, now, maxVisitsWithoutLead: NO_CAP });
    expect(dry.visitsWithoutLead).toBeGreaterThanOrEqual(2);
    expect(dry.consentOfDeletedVisits).toBeGreaterThanOrEqual(2);
    expect(await kept(old)).toEqual({ visit: true, consent: 1 });

    await retention(prisma, { apply: true, now, maxVisitsWithoutLead: NO_CAP });
    for (const { id } of others) expect((await kept(id)).visit).toBe(true);
    expect(await kept(old)).toEqual({ visit: false, consent: 0 });
    expect(await kept(stale)).toEqual({ visit: false, consent: 0 });
    expect(await kept(clicked)).toEqual({ visit: true, consent: 1 });
    expect(await kept(fresh)).toEqual({ visit: true, consent: 1 });
  });

  it("past the cap, deletes the oldest visits, but none seen in the last day or with a lead", async () => {
    // Before every other visit in the shared test database, so deleting can reach only these.
    const then = new Date("1990-06-01T00:00:00Z");
    const daysBefore = (n: number) => (now.getTime() - then.getTime()) / 86_400_000 + n;
    const idle = await visit(daysBefore(3), "synthetic-gclid-retention");
    const today = await visit(daysBefore(0.5));
    const submitted = await lead("1990-05-20T00:00:00Z", email());

    const result = await retention(prisma, { apply: true, now: then, maxVisitsWithoutLead: 0 });
    expect(result.visitsOverCap).toBeGreaterThanOrEqual(1);
    expect(await kept(idle)).toMatchObject({ visit: false });
    expect(await kept(today)).toMatchObject({ visit: true });
    expect(await kept(submitted.sessionId)).toMatchObject({ visit: true });
  });

  it("deletes finished jobs past their time, never failed ones", async () => {
    const queues = await createIsolatedSchema(loadEnv(["databaseDirect"]).DIRECT_URL);
    try {
      const boss = queues.boss();
      await boss.start();
      await ensureQueues(boss);
      const send = () => boss.send(HUBSPOT_UPSERT_QUEUE, {}, { singletonKey: randomUUID() });
      const [done, failed, recent] = [await send(), await send(), await send()] as [
        string,
        string,
        string,
      ];
      await boss.fetch(HUBSPOT_UPSERT_QUEUE, { batchSize: 3 });
      await boss.complete(HUBSPOT_UPSERT_QUEUE, [done, recent]);
      await boss.fail(HUBSPOT_UPSERT_QUEUE, failed);
      await prisma.$executeRawUnsafe(
        `UPDATE ${queues.schema}.job SET completed_on = $1, state =
           CASE WHEN id = $3::uuid THEN 'failed'::${queues.schema}.job_state ELSE state END
         WHERE id <> $2::uuid`,
        ago(41),
        recent,
        failed,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE ${queues.schema}.job SET completed_on = $1 WHERE id = $2::uuid`,
        ago(39),
        recent,
      );
      const options = { now, pgBossSchema: queues.schema };
      expect((await retention(prisma, { apply: false, ...options })).finishedJobs).toBe(1);
      expect((await retention(prisma, { apply: true, ...options })).finishedJobs).toBe(1);
      const left = await prisma.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id::text AS id FROM ${queues.schema}.job WHERE name = $1`,
        HUBSPOT_UPSERT_QUEUE,
      );
      expect(left.map((r) => r.id).sort()).toEqual([failed, recent].sort());
    } finally {
      await queues.drop();
    }
  }, 30_000);
});

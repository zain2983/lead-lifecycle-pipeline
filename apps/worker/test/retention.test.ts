import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { erase, parseEraseArgs } from "../src/ops/erase.ts";
import { retention } from "../src/ops/retention.ts";

/**
 * Real Postgres. The retention test lives in the year 2000, so its cutoffs reach only its own rows in the
 * shared test database.
 */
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

    const dry = await retention(prisma, { apply: false, now });
    expect(dry.visitsWithoutLead).toBeGreaterThanOrEqual(1);
    expect(dry.leadPersonalData).toBeGreaterThanOrEqual(1);
    expect((await read(old.id)).email).not.toBeNull();

    await retention(prisma, { apply: true, now });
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

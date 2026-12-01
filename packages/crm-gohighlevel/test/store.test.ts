import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type GoHighLevelWebhook,
  isOwnWrite,
  parseWebhook,
  prismaGoHighLevelTokenStore,
  registerOwnWrite,
  storeGoHighLevelEvent,
} from "../src/index.ts";
import { type FixtureEvent, fakeId, webhookBody } from "../src/testing/index.ts";

let prisma: PrismaClient;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma?.$disconnect();
});

const event = (input: FixtureEvent): GoHighLevelWebhook => {
  const parsed = parseWebhook(JSON.stringify(webhookBody(input)));
  if (parsed.kind !== "event") throw new Error("bad fixture");
  return parsed.event;
};
const store = (e: GoHighLevelWebhook) => prisma.$transaction((tx) => storeGoHighLevelEvent(tx, e));

async function lead(email = `ghl-${randomUUID()}@example.com`, submittedAt = new Date()) {
  const row = await prisma.lead.create({
    data: {
      source: "web_form",
      browserEventId: randomUUID(),
      email,
      submittedAt,
      submittedTimeZone: "UTC",
      submittedAtLocal: submittedAt.toISOString(),
    },
  });
  return { id: row.id, email };
}

describe("stored events and links", () => {
  it("stores one delivery once", async () => {
    const e = event({ type: "OpportunityStageUpdate", locationId: fakeId(), id: fakeId() });
    expect((await store(e)).row).toMatchObject({ outcome: null, leadId: null });
    expect((await store(e)).row).toBeNull();
    expect(await prisma.goHighLevelEvent.count({ where: { locationId: e.locationId } })).toBe(1);
  });

  it("links a contact to the oldest lead with its address, and its waiting changes with it", async () => {
    const [locationId, contactId] = [fakeId(), fakeId()];
    const first = await lead(undefined, new Date("2026-11-01T00:00:00Z"));
    await lead(first.email);
    const waiting = await store(
      event({ type: "OpportunityStageUpdate", locationId, id: fakeId(), fields: { contactId } }),
    );
    const contact = await store(
      event({ type: "ContactCreate", locationId, id: contactId, fields: { email: first.email } }),
    );
    expect(contact).toMatchObject({ linked: true, row: { leadId: first.id } });
    expect(
      await prisma.goHighLevelEvent.findUniqueOrThrow({ where: { id: waiting.row?.id } }),
    ).toMatchObject({ leadId: first.id });
    // A link is never moved, and a later change gets it at once.
    const other = await lead();
    const moved = await store(
      event({ type: "ContactUpdate", locationId, id: contactId, fields: { email: other.email } }),
    );
    expect(moved).toMatchObject({ linked: false, row: { leadId: first.id } });
  });

  it("stores no address, and links none outside the reserved domains", async () => {
    const [locationId, contactId] = [fakeId(), fakeId()];
    const result = await store(
      event({
        type: "ContactCreate",
        locationId,
        id: contactId,
        fields: { email: "someone@company.test", firstName: "Synthetic" },
      }),
    );
    expect(result.linked).toBe(false);
    const rows = await prisma.$queryRaw<{ row: string }[]>`
      SELECT to_jsonb(e)::text AS row FROM gohighlevel_event e WHERE location_id = ${locationId}`;
    expect(rows[0]?.row).not.toMatch(/someone@|Synthetic/);
    expect(await prisma.goHighLevelContactLink.count({ where: { locationId } })).toBe(0);
  });

  it("recognises a registered write coming back, for that field, value and time only", async () => {
    const write = { locationId: fakeId(), opportunityId: fakeId() };
    const at = new Date("2026-11-30T10:00:00Z");
    await registerOwnWrite(prisma, { ...write, field: "stage", value: "s-sql" }, at);
    const change = {
      locationId: write.locationId,
      objectId: write.opportunityId,
      eventType: "OpportunityStageUpdate",
      pipelineId: "p",
      pipelineStageId: "s-sql",
      status: "open",
      occurredAt: new Date("2026-11-30T10:00:02Z"),
    };
    expect(await isOwnWrite(prisma, change)).toBe(true);
    for (const other of [
      { pipelineStageId: "s-showed" },
      { objectId: fakeId() },
      { occurredAt: new Date("2026-11-30T10:10:01Z") },
      { occurredAt: new Date("2026-11-30T09:54:59Z") },
      // A status event says nothing about the stage we wrote.
      { eventType: "OpportunityStatusUpdate" },
    ]) {
      expect(await isOwnWrite(prisma, { ...change, ...other }), JSON.stringify(other)).toBe(false);
    }
  });

  it("serialises token refreshes and drops a replacement when the work fails", async () => {
    const tokens = prismaGoHighLevelTokenStore(prisma);
    const locationId = fakeId();
    const secret = (n: number) => ({
      ciphertext: new Uint8Array([n]),
      iv: new Uint8Array(12),
      authTag: new Uint8Array(16),
    });
    await tokens.save({
      locationId,
      companyId: null,
      refreshToken: secret(1),
      scopes: [],
      accessTokenExpiresAt: null,
    });
    const spend = () =>
      tokens.withLock(locationId, async (stored, replace) => {
        const n = stored?.refreshToken.ciphertext[0] ?? 0;
        await replace({
          at: new Date(),
          accessTokenExpiresAt: new Date(),
          refreshToken: secret(n + 1),
        });
        return n;
      });
    expect((await Promise.all([spend(), spend(), spend()])).sort()).toEqual([1, 2, 3]);
    await expect(
      tokens.withLock(locationId, async (_stored, replace) => {
        await replace({
          at: new Date(),
          accessTokenExpiresAt: new Date(),
          refreshToken: secret(99),
        });
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(await spend()).toBe(4);
  });
});

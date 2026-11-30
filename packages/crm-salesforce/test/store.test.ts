import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseChangeEvent } from "../src/events.ts";
import { rereadPending } from "../src/reread-pending.ts";
import {
  linkByEmail,
  markReplayRefused,
  readReplayCursor,
  saveReplayCursor,
  storeChangeEvent,
} from "../src/store.ts";
import { changeEvent, FakeRecordReader, type FixtureChange, fakeId } from "../src/testing/index.ts";

/** Real Postgres. Rows stay behind, so every test has its own org ID and addresses. */
let prisma: PrismaClient;
let orgId: string;
beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
beforeEach(() => {
  orgId = fakeId("00D");
});
afterAll(() => prisma.$disconnect());

const address = () => `sf.${randomUUID()}@example.com`;

async function ourLead(email: string, over: { siteId?: string; submittedAt?: Date } = {}) {
  const submittedAt = over.submittedAt ?? new Date("2026-11-01T10:00:00Z");
  return prisma.lead.create({
    data: {
      source: "web_form",
      browserEventId: randomUUID(),
      email,
      siteId: over.siteId,
      submittedAt,
      submittedTimeZone: "UTC",
      submittedAtLocal: submittedAt.toISOString(),
    },
  });
}

async function site() {
  const key = `sf-${randomUUID()}`;
  return prisma.site.create({
    data: {
      key,
      name: key,
      domain: `${key}.example.com`,
      vertical: "b2b_saas",
      timeZone: "UTC",
    },
  });
}

const store = (change: FixtureChange | Record<string, unknown>, replay = 1) => {
  const payload = "entity" in change ? changeEvent(change as FixtureChange) : change;
  return prisma.$transaction((tx) =>
    storeChangeEvent(tx, orgId, parseChangeEvent(payload), new Uint8Array([replay])),
  );
};
const rows = () =>
  prisma.salesforceChangeEvent.findMany({ where: { orgId }, orderBy: { id: "asc" } });
const links = async () =>
  Object.fromEntries(
    (await prisma.salesforceRecordLink.findMany({ where: { orgId } })).map((link) => [
      link.recordId,
      [link.entityName, link.leadId, link.matchedBy],
    ]),
  );

describe("storing a change", () => {
  it("stores one row per record, once, whatever replay ID a repeat has", async () => {
    const recordIds = [fakeId("006"), fakeId("006"), fakeId("006")];
    const change = {
      entity: "Opportunity",
      recordIds,
      fields: { StageName: "Closed Won" },
      transactionKey: randomUUID(),
    };
    expect((await store(change, 1)).created.map((row) => row.recordId)).toEqual(recordIds);
    expect((await store(change, 2)).created).toEqual([]);
    const stored = await rows();
    expect(stored).toHaveLength(3);
    expect(stored[0]).toMatchObject({ fields: { StageName: "Closed Won" }, rereadStatus: null });
    expect([...(stored[0]?.replayId ?? [])]).toEqual([1]);
  });

  it("stores no name, email or phone, and no other object", async () => {
    const email = address();
    await store({
      entity: "Lead",
      recordIds: [fakeId("00Q")],
      changeType: "CREATE",
      fields: { Email: email, Name: { LastName: "Quill" }, Phone: "+1 201-555-0133" },
    });
    await store({ entity: "Account", recordIds: [fakeId("001")] });
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(
      JSON.stringify(stored, (_, value) => (typeof value === "bigint" ? `${value}` : value)),
    ).not.toMatch(/Quill|555-0133|@example/);
  });

  it("is held to the allow-list and to gaps never converting by the database", async () => {
    const { created } = await store({
      entity: "Opportunity",
      recordIds: [fakeId("006")],
      changeType: "GAP_UPDATE",
    });
    const id = created[0]?.id;
    await expect(
      prisma.salesforceChangeEvent.update({ where: { id }, data: { fields: { Email: "x" } } }),
    ).rejects.toThrow(/fields_allow_list/);
    await expect(
      prisma.salesforceChangeEvent.update({ where: { id }, data: { rereadStatus: null } }),
    ).rejects.toThrow(/reread_iff_gap/);
    await expect(
      prisma.salesforceChangeEvent.update({
        where: { id },
        data: { conversionEventId: randomUUID() },
      }),
    ).rejects.toThrow(/gap_never_converts|foreign key/i);
  });
});

describe("linking to a lead", () => {
  it("links a Lead record by email, then what its conversion names", async () => {
    const email = address();
    const lead = await ourLead(email);
    await ourLead(email, { submittedAt: new Date("2026-11-20T10:00:00Z") });
    const [record, contact, opportunity] = [fakeId("00Q"), fakeId("003"), fakeId("006")];
    // The opportunity's creation comes first, as in a real conversion.
    await store({ entity: "Opportunity", recordIds: [opportunity], changeType: "CREATE" });
    await store({
      entity: "Lead",
      recordIds: [record],
      changeType: "CREATE",
      fields: { Email: email.toUpperCase() },
    });
    const converted = await store({
      entity: "Lead",
      recordIds: [record],
      fields: {
        Status: "Closed - Converted",
        ConvertedContactId: contact,
        ConvertedOpportunityId: opportunity,
      },
    });
    expect(converted.linked).toEqual([contact, opportunity]);
    expect(converted.created[0]?.leadId).toBe(lead.id);
    expect(await links()).toEqual({
      [record]: ["Lead", lead.id, "email"],
      [contact]: ["Contact", lead.id, "converted_lead"],
      [opportunity]: ["Opportunity", lead.id, "converted_lead"],
    });
    expect((await rows()).map((row) => row.leadId)).toEqual([lead.id, lead.id, lead.id]);
  });

  it("follows a conversion stored before its lead record was linked", async () => {
    const email = address();
    const [record, opportunity] = [fakeId("00Q"), fakeId("006")];
    await store({
      entity: "Lead",
      recordIds: [record],
      fields: { ConvertedOpportunityId: opportunity },
    });
    expect(await links()).toEqual({});
    const lead = await ourLead(email);
    const result = await store({
      entity: "Lead",
      recordIds: [record],
      fields: { Email: email },
    });
    expect(result.linked).toEqual([record, opportunity]);
    expect((await links())[opportunity]).toEqual(["Opportunity", lead.id, "converted_lead"]);
  });

  it("guesses nothing: unreserved, unknown or several sites", async () => {
    const link = (email: string) =>
      prisma.$transaction((tx) => linkByEmail(tx, { orgId, recordId: fakeId("00Q"), email }));
    expect(await link("someone@not-reserved.invalid")).toMatchObject({
      outcome: "email_not_reserved",
    });
    expect(await link(address())).toMatchObject({ outcome: "no_lead_with_email" });
    const shared = address();
    await ourLead(shared, { siteId: (await site()).id });
    await ourLead(shared, { siteId: (await site()).id });
    expect(await link(shared)).toMatchObject({ outcome: "email_matches_several_sites" });
    expect(await links()).toEqual({});
  });

  it("never moves a link", async () => {
    const [first, second] = [address(), address()];
    const lead = await ourLead(first);
    await ourLead(second);
    const record = fakeId("00Q");
    for (const email of [first, second]) {
      await store({ entity: "Lead", recordIds: [record], fields: { Email: email } });
    }
    expect(await links()).toEqual({ [record]: ["Lead", lead.id, "email"] });
  });
});

describe("gap events and their re-read", () => {
  it("records them, re-reads what names a record, and keeps what didn't answer", async () => {
    const email = address();
    const lead = await ourLead(email);
    const [found, gone, silent] = [fakeId("00Q"), fakeId("00Q"), fakeId("00Q")];
    const opportunity = fakeId("006");
    await store({ entity: "Lead", recordIds: [found, gone, silent], changeType: "GAP_UPDATE" });
    await store({ entity: "Opportunity", recordIds: ["006*"] });
    await store({
      entity: "Opportunity",
      recordIds: ["000000000000000AAA"],
      changeType: "GAP_OVERFLOW",
    });
    const reader = new FakeRecordReader(
      new Map<string, Record<string, unknown> | Error>([
        [found, { Email: email, ConvertedOpportunityId: opportunity, Company: "Kestrel" }],
        [silent, new Error(`timed out reading ${email}`)],
      ]),
    );
    const linked: string[][] = [];
    const logged: Record<string, unknown>[] = [];
    const run = () =>
      rereadPending({
        prisma,
        reader,
        orgId,
        onLinked: async (_, ids) => void linked.push(ids),
        log: (line) => void logged.push(line),
      });
    expect(await run()).toEqual({ done: 1, notFound: 1, unanswered: 1 });
    expect((await rows()).map((row) => row.rereadStatus)).toEqual([
      "done",
      "not_found",
      "pending",
      "resync_needed",
      "resync_needed",
    ]);
    expect((await rows())[0]).toMatchObject({
      leadId: lead.id,
      rereadResult: { ConvertedOpportunityId: opportunity },
      conversionEventId: null,
    });
    expect(linked).toEqual([[found, opportunity]]);
    expect(JSON.stringify(logged.map((line) => line.error))).not.toContain(email);
    // Only what is still pending is asked again.
    reader.records.set(silent, { Status: "Open - Not Contacted" });
    expect(await run()).toEqual({ done: 1, notFound: 0, unanswered: 0 });
    expect(reader.reads).toHaveLength(4);
  });
});

describe("the replay cursor", () => {
  it("keeps the last ID, and when one was refused", async () => {
    const topic = "/data/ChangeEvents";
    expect(await readReplayCursor(prisma, orgId, topic)).toBeNull();
    for (const byte of [1, 2]) {
      await prisma.$transaction((tx) => saveReplayCursor(tx, orgId, topic, new Uint8Array([byte])));
    }
    expect([...((await readReplayCursor(prisma, orgId, topic))?.replayId ?? [])]).toEqual([2]);
    const at = new Date("2026-12-01T00:00:00Z");
    await markReplayRefused(prisma, orgId, topic, at);
    expect(await readReplayCursor(prisma, orgId, topic)).toEqual({ replayId: null, refusedAt: at });
  });
});

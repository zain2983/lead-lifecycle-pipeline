import { createHash, randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HubSpotClient } from "../src/api.ts";
import { purgeLeadPii, upsertHubSpotDirectLead } from "../src/leads.ts";
import { ensureContactProperties } from "../src/properties.ts";
import { type FakeHubSpot, startFakeHubSpot } from "../src/testing/fake-hubspot.ts";
import { upsertWebFormLead } from "../src/web-lead.ts";

// Real, migrated Postgres and the fake HubSpot. Every run uses its own portal ID and emails.
let prisma: PrismaClient;
let hubspot: FakeHubSpot;
let client: HubSpotClient;
let portalId: bigint;
let email: string;

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await prisma?.$disconnect();
});
beforeEach(async () => {
  portalId = BigInt(700_000_000_000 + randomInt(1_000_000_000));
  email = `web.${randomUUID().slice(0, 8)}@example.com`;
  hubspot = await startFakeHubSpot({ token: "synthetic-key" });
  client = new HubSpotClient({ token: "synthetic-key", baseUrl: hubspot.url, maxRetries: 0 });
  await ensureContactProperties(client);
});
afterEach(async () => {
  await hubspot.close();
});

const deps = () => ({ prisma, clientFor: () => client });

async function webLead(
  over: {
    submittedAt?: Date;
    target?: bigint | null;
    adStorage?: "granted" | "denied";
    gpc?: boolean;
  } = {},
) {
  return prisma.lead.create({
    data: {
      source: "web_form",
      browserEventId: randomUUID(),
      email,
      firstName: "Web",
      lastName: "Lead",
      phone: "+1 201-555-0142",
      submission: { gclid: "Synthetic-GCLID-AbC", fbclid: "Synthetic-FbClId" },
      submittedAt: over.submittedAt ?? new Date(),
      submittedTimeZone: "Asia/Karachi",
      submittedAtLocal: "2026-11-30T12:00:00+05:00",
      hubspotTargetPortalId: over.target === undefined ? portalId : over.target,
      consentRecords: {
        create: {
          adStorage: over.adStorage ?? "granted",
          analyticsStorage: "denied",
          adUserData: "granted",
          adPersonalization: "denied",
          gpc: over.gpc ?? false,
          source: "form",
          recordedAt: new Date(),
        },
      },
    },
  });
}

const leadsOfEmail = () =>
  prisma.lead.findMany({ where: { email }, orderBy: { createdAt: "asc" } });

describe("upsertWebFormLead", () => {
  it("creates the contact and stamps its ID on the same Lead", async () => {
    const lead = await webLead();
    const result = await upsertWebFormLead(deps(), lead.id);
    expect(result).toMatchObject({ outcome: "stamped", contact: "created" });
    const stamped = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(stamped.hubspotPortalId).toBe(portalId);
    const contact = hubspot.snapshot().contacts.find((c) => c.properties.email === email);
    expect(contact?.id).toBe(stamped.hubspotContactId?.toString());
    expect(contact?.properties).toMatchObject({
      click_gclid: "Synthetic-GCLID-AbC",
      click_fbclid: "Synthetic-FbClId",
      consent_ad_user_data: "granted",
      consent_ad_personalization: "denied",
      consent_gpc: "false",
    });
    // The webhook that follows finds the Lead: no second one.
    const triage = await upsertHubSpotDirectLead(
      { prisma, hubspot: client },
      { portalId, contactId: BigInt(contact?.id ?? 0) },
    );
    expect(triage).toEqual({ outcome: "exists", leadId: lead.id });
    expect(await leadsOfEmail()).toHaveLength(1);
    // Running it again changes nothing.
    expect((await upsertWebFormLead(deps(), lead.id)).outcome).toBe("already_stamped");
  });

  // A row stored before the rule changed can still hold identifiers: they are not written on.
  it.each([{ adStorage: "denied" as const }, { gpc: true }])(
    "writes no click ID with %o",
    async (over) => {
      const lead = await webLead(over);
      await upsertWebFormLead(deps(), lead.id);
      const contact = hubspot.snapshot().contacts.find((c) => c.properties.email === email);
      expect(contact?.properties).toMatchObject({ consent_gpc: String("gpc" in over) });
      expect(JSON.stringify(contact?.properties)).not.toContain("Synthetic-");
    },
  );

  it("lets a triage job that arrives first stamp the waiting Lead, matched by email", async () => {
    const lead = await webLead();
    const contactId = BigInt(hubspot.mutate.addContact({ email: email.toUpperCase() }));
    const triage = await upsertHubSpotDirectLead(
      { prisma, hubspot: client },
      { portalId, contactId },
    );
    expect(triage).toEqual({ outcome: "exists", leadId: lead.id, matchedBy: "email" });
    expect(await leadsOfEmail()).toHaveLength(1);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).hubspotContactId).toBe(
      contactId,
    );
  });

  it("does not match a Lead meant for another portal", async () => {
    await webLead({ target: portalId + 1n });
    const contactId = BigInt(hubspot.mutate.addContact({ email }));
    const triage = await upsertHubSpotDirectLead(
      { prisma, hubspot: client },
      { portalId, contactId },
    );
    expect(triage.outcome).toBe("created");
    expect(await leadsOfEmail()).toHaveLength(2);
  });

  it("keeps one Lead per contact: a repeat submission stays unstamped, and is purged with it", async () => {
    const first = await webLead({ submittedAt: new Date(Date.now() - 60_000) });
    const second = await webLead();
    const a = await upsertWebFormLead(deps(), first.id);
    const b = await upsertWebFormLead(deps(), second.id);
    expect(a.outcome).toBe("stamped");
    expect(b).toMatchObject({ outcome: "contact_held_by_other_lead", holderLeadId: first.id });
    const contactId = BigInt((a as { contactId: string }).contactId);
    await prisma.$transaction((tx) => purgeLeadPii(tx, portalId, contactId));
    const rows = await prisma.lead.findMany({ where: { id: { in: [first.id, second.id] } } });
    expect(rows.map((r) => [r.email, r.submission, r.piiPurgedAt !== null])).toEqual([
      [null, null, true],
      [null, null, true],
    ]);
  });

  it("purges at the stamp when the deletion arrived before it", async () => {
    const lead = await webLead();
    const contactId = BigInt(hubspot.mutate.addContact({ email }));
    await prisma.crmEvent.create({
      data: {
        dedupeKey: `v1:${createHash("sha256").update(`${portalId}:${contactId}`).digest("hex")}`,
        portalId,
        subscriptionId: 1n,
        subscriptionType: "contact.privacyDeletion",
        objectId: contactId,
        eventId: 1n,
        occurredAt: new Date(),
        attemptNumber: 0,
        rawPayload: {},
      },
    });
    expect(await upsertWebFormLead(deps(), lead.id)).toMatchObject({ reason: "privacy_deleted" });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).email).toBeNull();
  });

  it("throws on HubSpot's error without the email in the message, leaving the Lead unstamped", async () => {
    const lead = await webLead();
    hubspot.failNext(
      { path: /batch\/upsert/ },
      { status: 400, body: { status: "error", message: `Email ${email} is invalid` } },
    );
    const error = await upsertWebFormLead(deps(), lead.id).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("[email]");
    expect((error as Error).message).not.toContain(email);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).hubspotContactId,
    ).toBeNull();
  });
});

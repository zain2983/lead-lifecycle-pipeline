import { randomInt, randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { ensureContactProperties, HubSpotClient } from "@repo/crm-hubspot";
import { startFakeHubSpot } from "@repo/crm-hubspot/testing";
import { createPrismaClient } from "@repo/db";
import { HUBSPOT_UPSERT_QUEUE, type Job } from "@repo/queue";
import { afterAll, describe, expect, it } from "vitest";
import { createHubSpotUpsertHandler, hubspotUpsertHandlersFromEnv } from "../src/hubspot-upsert.ts";

// Real Postgres, fake HubSpot.
const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
afterAll(async () => {
  await prisma.$disconnect();
});

const job = (data: unknown) => ({ id: "job", data }) as unknown as Job<unknown>;

describe("the hubspot-upsert job", () => {
  it("creates the contact and stamps the web-form lead", async () => {
    const hubspot = await startFakeHubSpot({ token: "synthetic-key" });
    const client = new HubSpotClient({ token: "synthetic-key", baseUrl: hubspot.url });
    await ensureContactProperties(client);
    const portalId = BigInt(500_000_000_000 + randomInt(1_000_000_000));
    const lead = await prisma.lead.create({
      data: {
        source: "web_form",
        browserEventId: randomUUID(),
        email: `queued.${randomUUID().slice(0, 8)}@example.com`,
        submittedAt: new Date(),
        submittedTimeZone: "UTC",
        submittedAtLocal: "2026-11-30T12:00:00+00:00",
        hubspotTargetPortalId: portalId,
      },
    });
    const handler = createHubSpotUpsertHandler({ prisma, clientFor: () => client, log: () => {} });
    expect(await handler(job({ leadId: lead.id, portalId: portalId.toString() }))).toMatchObject({
      outcome: "stamped",
    });
    const stamped = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(stamped.hubspotContactId).not.toBeNull();
    await expect(handler(job({ leadId: "nope" }))).rejects.toThrow("leadId");
    await hubspot.close();
  });

  it("is consumed only with the HubSpot app's credentials", () => {
    expect(hubspotUpsertHandlersFromEnv({ prisma, log: () => {}, source: {} })).toEqual({});
    const handlers = hubspotUpsertHandlersFromEnv({
      prisma,
      log: () => {},
      source: {
        HUBSPOT_CLIENT_ID: "id",
        HUBSPOT_CLIENT_SECRET: "secret",
        TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
      },
    });
    expect(Object.keys(handlers)).toEqual([HUBSPOT_UPSERT_QUEUE]);
  });
});

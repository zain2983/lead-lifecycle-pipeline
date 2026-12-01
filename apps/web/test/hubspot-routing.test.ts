import { loadEnv } from "@repo/core";
import type { HubSpotWebhookEvent } from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import {
  APP_QUEUES,
  contactKey,
  drainQueues,
  ensureQueues,
  type PgBoss,
  TRIAGE_QUEUE,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scheduleAfterDrain } from "../lib/after-drain.ts";
import { ingestHubSpotEvents } from "../lib/hubspot/intake.ts";

/**
 * PLAN Phase 4.5: the intake, the router and the real queue definitions together, on real Postgres, in
 * this file's own pg-boss schema so `triage` can be consumed here. The `crm_event` rows use a portal ID
 * nothing else uses.
 */
const portalId = 900000445;
const contactId = 610000000445;

let prisma: PrismaClient;
let isolated: IsolatedSchema;
let boss: PgBoss;
let logged: Record<string, unknown>[];
let runs: unknown[];

const cleanup = () => prisma.crmEvent.deleteMany({ where: { portalId: BigInt(portalId) } });

beforeAll(async () => {
  const { DATABASE_URL } = loadEnv(["database"]);
  prisma = createPrismaClient(DATABASE_URL);
  await cleanup();
  isolated = await createIsolatedSchema(DATABASE_URL);
  boss = isolated.boss();
  await boss.start();
  await ensureQueues(boss);
  logged = [];
  runs = [];
});
afterAll(async () => {
  await isolated?.drop();
  await cleanup();
  await prisma?.$disconnect();
});

let eventId = 4200000000;
function event(fields: Partial<HubSpotWebhookEvent>): HubSpotWebhookEvent {
  eventId++;
  return {
    eventId,
    subscriptionId: 5100001,
    portalId,
    appId: 7100001,
    occurredAt: 1795792181733 + eventId,
    subscriptionType: "contact.propertyChange",
    attemptNumber: 0,
    objectId: contactId,
    ...fields,
  };
}

const deliver = (events: HubSpotWebhookEvent[]) =>
  ingestHubSpotEvents(prisma, boss, events, { log: (line) => void logged.push(line) });

/** Run every ready triage job, as the local worker would. */
const runTriage = () =>
  drainQueues(
    boss,
    { [TRIAGE_QUEUE]: async (job) => void runs.push(job.data) },
    { timeoutSeconds: 10 },
  );

async function jobCounts() {
  const counts: Record<string, number> = {};
  for (const { name } of APP_QUEUES) counts[name] = (await boss.findJobs(name)).length;
  return counts;
}

describe("one approval gives exactly one triage run", () => {
  const creation = event({
    subscriptionType: "object.creation",
    objectTypeId: "0-1",
    changeSource: "INTEGRATION",
  });

  it("a duplicate webhook gives one triage job, keyed to the contact", async () => {
    const answers = [
      await deliver([creation, { ...creation, attemptNumber: 1 }]),
      await deliver([{ ...creation, attemptNumber: 2 }]),
    ];
    expect(answers.map((a) => a.enqueued)).toEqual([1, 0]);
    const jobs = await boss.findJobs(TRIAGE_QUEUE);
    expect(jobs.map((job) => job.singletonKey)).toEqual([contactKey(portalId, contactId)]);

    await runTriage();
    expect(runs).toHaveLength(1);
  });

  it("the approved write coming back as property changes starts no second run", async () => {
    // What Phase 5's approved HubSpot update comes back as: our integration's own property changes.
    const writeBack = [
      ["triage_disposition", "qualified"],
      ["hs_lead_status", "OPEN"],
      ["lifecyclestage", "marketingqualifiedlead"],
    ].map(([propertyName, propertyValue]) =>
      event({ propertyName, propertyValue, changeSource: "INTEGRATION", sourceId: "64126410" }),
    );
    logged = [];
    expect(await deliver(writeBack)).toMatchObject({ stored: 3, enqueued: 12 });
    await deliver(writeBack.map((e) => ({ ...e, attemptNumber: 1 })));

    expect(logged).toHaveLength(3);
    for (const line of logged) {
      expect(line).toMatchObject({
        decision: "enqueue_conversion",
        ownChange: true,
        queues: [
          "conversion-google",
          "conversion-meta",
          "conversion-microsoft",
          "conversion-tiktok",
        ],
      });
    }
    await runTriage();
    expect(runs).toHaveLength(1);
    // The one triage job is the creation's, completed; the write back went only to the conversion queues.
    expect(await jobCounts()).toEqual({
      triage: 1,
      "conversion-google": 3,
      "conversion-meta": 3,
      "conversion-microsoft": 3,
      "conversion-tiktok": 3,
      "hubspot-upsert": 0,
    });
  });
});

describe("the webhook route's after() drain", () => {
  it("schedules nothing while no queue is DB-only, and refuses triage", () => {
    const scheduled: unknown[] = [];
    const schedule = (task: () => Promise<void>) => void scheduled.push(task);
    expect(scheduleAfterDrain(schedule, "unused")).toBe(false);
    expect(() =>
      scheduleAfterDrain(schedule, "unused", { [TRIAGE_QUEUE]: async () => {} }),
    ).toThrow(/DB-only/);
    expect(scheduled).toEqual([]);
  });
});

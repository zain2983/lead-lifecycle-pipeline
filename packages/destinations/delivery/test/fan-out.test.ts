import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import { purgeLeadPii } from "@repo/crm-hubspot";
import {
  APP_QUEUES,
  CONVERSION_META_QUEUE,
  ensureQueues,
  type Job,
  type PgBoss,
  queueDefinitions,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CRM_CLICKS_MAX_AGE_MS, storeCrmClicks } from "../src/crm-clicks.ts";
import { QUEUE_OF } from "../src/deliver.ts";
import { createRecordHandler } from "../src/handlers.ts";
import { redeliver } from "../src/redeliver.ts";
import { startWorld, type World } from "./helpers.ts";

// One stage change: read HubSpot once, then fan out to the destinations (fakes).
let world: World;
beforeEach(async () => {
  world = await startWorld();
});
afterEach(() => world.close());

const record = (data: object, id = "record-job") =>
  createRecordHandler(world.deps)({ id, data } as Job<unknown>) as Promise<{
    conversionEventId: string;
    destinations: Record<string, string>;
  }>;
const saas = () => world.seededContact((lead) => lead.vertical === "b2b_saas");
const contactReads = () =>
  world.hubspot.requests.filter((r) => r.method === "GET" && r.path.includes("/contacts/"));
const clicksOf = async (id: string) =>
  (await world.prisma.conversionEvent.findUniqueOrThrow({ where: { id } })).crmClicks as {
    readAt: string;
    properties: Record<string, string> | null;
  } | null;
/** Run every send the fan-out scheduled, as the destinations' workers would. */
async function sendAll() {
  for (const followUp of world.scheduled.splice(0)) {
    const destination = followUp.queue === QUEUE_OF.google ? "google" : "meta";
    if (followUp.data.kind === "send") await world.run(destination, followUp.data);
  }
}

describe("one HubSpot read per stage change", () => {
  it("reads the contact once for all destinations, and queues only the configured ones", async () => {
    const contact = saas();
    // The first change also makes the lead (one more read, once per contact).
    await record(await world.change({ objectId: contact.id }), "first");
    await sendAll();
    // The status poll that send scheduled.
    world.scheduled.length = 0;
    const before = contactReads().length;

    const second = await record(
      await world.change({ objectId: contact.id, value: "marketingqualifiedlead" }),
      "second",
    );
    expect(second.destinations).toEqual({
      google: "queued",
      meta: "queued",
      microsoft: "destination_not_configured",
      tiktok: "destination_not_configured",
    });
    expect(world.scheduled.map((f) => [f.queue, f.data.kind, f.singletonKey])).toEqual([
      [QUEUE_OF.google, "send", `${world.portalId}:${contact.id}`],
      [QUEUE_OF.meta, "send", `${world.portalId}:${contact.id}`],
    ]);
    await sendAll();
    expect(contactReads()).toHaveLength(before + 1);
    expect(world.meta.requests).toHaveLength(2);
    const { status } = await world.rows(second.conversionEventId);
    expect(status.map((s) => [s.destination, s.state])).toEqual([
      ["google", "pending"],
      ["meta", "accepted"],
      ["microsoft", "not_sent_policy"],
      ["tiktok", "not_sent_policy"],
    ]);
  });

  it("makes the same send jobs when the record job runs again", async () => {
    const job = await world.change({ objectId: saas().id });
    await record(job);
    await record(job);
    expect(world.scheduled).toHaveLength(2);
  });

  it("reads nothing when no destination is configured for the site", async () => {
    const contact = saas();
    const first = await record(await world.change({ objectId: contact.id }), "first");
    const { leadId } = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { id: first.conversionEventId },
    });
    // A site of its own: the synthetic sites are shared with other tests.
    const key = `fan-out-${randomUUID()}`;
    const site = await world.prisma.site.create({
      data: {
        key,
        name: key,
        domain: `${key}.example.com`,
        vertical: "b2b_saas",
        sensitive: false,
        timeZone: "UTC",
        routingConfig: { destinations: [] },
      },
    });
    await world.prisma.lead.update({ where: { id: leadId }, data: { siteId: site.id } });
    world.scheduled.length = 0;
    const before = contactReads().length;
    const done = await record({ kind: "fan_out", conversionEventId: first.conversionEventId });
    expect(new Set(Object.values(done.destinations))).toEqual(
      new Set(["destination_not_configured"]),
    );
    await world.run("microsoft", { kind: "send", conversionEventId: first.conversionEventId });
    expect(contactReads()).toHaveLength(before);
    expect(world.scheduled).toEqual([]);
  });

  it("keeps click values only, and sends what was read", async () => {
    const contact = saas();
    const done = await record(await world.change({ objectId: contact.id }));
    const stored = await clicksOf(done.conversionEventId);
    expect(Object.keys(stored?.properties ?? {}).sort()).toEqual(["click_fbclid", "click_gclid"]);
    // A later edit on the CRM record isn't read by this change's sends.
    world.hubspot.mutate.contact(contact.record.person.email, { click_gclid: "synthetic-gclid-x" });
    await sendAll();
    const sent = world.google.ingests.find((i) => !i.validateOnly);
    expect(JSON.stringify(sent)).toContain(`synthetic-gclid-${contact.record.key}`);
  });

  it("reads again for a send a day later", async () => {
    const done = await record(await world.change({ objectId: saas().id }));
    const before = contactReads().length;
    world.clock.now = new Date(world.clock.now.getTime() + CRM_CLICKS_MAX_AGE_MS);
    await sendAll();
    expect(contactReads()).toHaveLength(before + 1);
    expect((await clicksOf(done.conversionEventId))?.readAt).toBe(world.clock.now.toISOString());
  });

  it("removes them with the person's data, and stores none afterwards", async () => {
    const contact = saas();
    const done = await record(await world.change({ objectId: contact.id }));
    await world.prisma.$transaction((tx) => purgeLeadPii(tx, world.portalId, contact.id));
    expect(await clicksOf(done.conversionEventId)).toBeNull();
    // A read that was already under way when the deletion arrived.
    await storeCrmClicks(
      world.prisma,
      done.conversionEventId,
      { properties: { click_gclid: "synthetic-gclid-late" } as never },
      world.clock.now,
    );
    expect(await clicksOf(done.conversionEventId)).toBeNull();
    const before = contactReads().length;
    await sendAll();
    expect(contactReads()).toHaveLength(before);
    expect(world.meta.requests).toEqual([]);
  });
});

describe("ops redeliver", () => {
  let isolated: IsolatedSchema;
  let boss: PgBoss;
  beforeAll(async () => {
    isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
    boss = isolated.boss("sweeper");
    await boss.start();
    await ensureQueues(boss, queueDefinitions(immediateRetries(APP_QUEUES)));
  });
  afterAll(async () => {
    await isolated?.drop();
  });

  it("drops the stored values, so the send reads what was fixed", async () => {
    world.meta.failNext({ status: 400, body: { error: { code: 100 } } });
    const done = await record(await world.change({ objectId: saas().id }));
    await sendAll();
    const [item] = await redeliver(world.prisma, boss, {
      destination: "meta",
      since: new Date(0),
      conversionEventId: done.conversionEventId,
      apply: true,
      now: () => world.clock.now,
    });
    expect(item?.action).toBe("reopened");
    expect(await clicksOf(done.conversionEventId)).toBeNull();
    expect(await boss.findJobs(CONVERSION_META_QUEUE)).toHaveLength(1);
  });
});

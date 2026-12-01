import { setTimeout as sleep } from "node:timers/promises";
import { loadEnv } from "@repo/core";
import {
  APP_QUEUES,
  conversionJobKey,
  ensureQueues,
  HUBSPOT_UPSERT_QUEUE,
  type PgBoss,
  type QueueHandlers,
  queueDefinitions,
  sweepOnce,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversionHandlers } from "../src/handlers.ts";
import { startWorld, type World } from "./helpers.ts";

/**
 * PLAN Phase 11.1: one sweeper pass under conversion load, on real Postgres and pg-boss, with the real
 * conversion handlers against fakes. `hubspot-upsert` has no handler before Phase 9, so a stand-in
 * records what it was given. `SWEEP_LOAD_CONTACTS` raises the load.
 */
const CONTACTS = Number(process.env.TEST_SWEEP_LOAD_CONTACTS ?? 60);
const STUCK_PER_QUEUE = 3;
/** The real queues, except a 5 s time limit (really 120 s) and immediate retries. */
const queues = immediateRetries().map((queue) => ({
  ...queue,
  options: { ...queue.options, expireInSeconds: 5 },
}));
const WORKED = queues.filter((q) => q.name !== "triage").map((q) => q.name);

let world: World;
let isolated: IsolatedSchema;
let producer: PgBoss;

beforeAll(async () => {
  expect(APP_QUEUES.map((q) => q.name)).toEqual(queues.map((q) => q.name));
  world = await startWorld({ unlimitedHubSpot: true });
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  producer = isolated.boss();
  await producer.start();
  await ensureQueues(producer, queueDefinitions(queues));
});
afterAll(async () => {
  await isolated?.drop();
  await world?.close();
});

describe("the sweeper under conversion load", () => {
  it("expires the jobs a dead process held, and drains every queue", async () => {
    for (let n = 0; n < CONTACTS; n++) {
      // Each its own synthetic record and email, so each is a lead of its own.
      const contact = world.seededContact(
        (lead) => lead.vertical === "b2b_saas",
        { email: `load.${n}@example.net` },
        1_000 + n,
      );
      const job = await world.change({ objectId: contact.id });
      const singletonKey = conversionJobKey(world.portalId, "contact", contact.id);
      for (const queue of WORKED) {
        const data = queue === HUBSPOT_UPSERT_QUEUE ? { n } : job;
        await producer.send(queue, data, { singletonKey });
      }
    }

    // A process that takes jobs and dies without settling them.
    const dead = isolated.boss();
    await dead.start();
    const stuck: { queue: string; id: string }[] = [];
    for (const queue of WORKED) {
      const jobs = await dead.fetch(queue, { batchSize: STUCK_PER_QUEUE });
      stuck.push(...jobs.map((j) => ({ queue, id: j.id })));
    }
    await dead.stop({ graceful: false });
    expect(stuck).toHaveLength(WORKED.length * STUCK_PER_QUEUE);
    await sleep(6_000);

    const upserts: unknown[] = [];
    const handlers: QueueHandlers = {
      ...conversionHandlers({
        ...world.deps,
        log: () => {},
        schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
          const delay = startAfter.getTime() - world.clock.now.getTime();
          await producer.send(queue, data, {
            id,
            singletonKey,
            startAfter: new Date(Date.now() + delay),
          });
        },
      }),
      [HUBSPOT_UPSERT_QUEUE]: async (job) => void upserts.push(job.data),
    };
    const sweeper = isolated.boss("sweeper", { monitorIntervalSeconds: 1 });
    await sweeper.start();
    const started = Date.now();
    const summary = await sweepOnce(sweeper, handlers, {
      budgetSeconds: 90,
      queues,
      schema: isolated.schema,
    });
    const seconds = (Date.now() - started) / 1000;
    // And a send to each of the two configured destinations, from each change's fan-out.
    const total = CONTACTS * WORKED.length + CONTACTS * 2;
    console.info(
      JSON.stringify({
        msg: "sweep under load",
        jobs: total,
        stuck: stuck.length,
        processed: summary.processed,
        failed: summary.failed,
        supervisedMs: summary.supervisedMs,
        seconds,
        jobsPerSecond: Math.round(total / seconds),
        hubspotRequests: world.hubspot.requests.length,
      }),
    );
    expect(summary).toMatchObject({ processed: total, failed: 0, timedOut: false, blocked: [] });

    for (const { queue, id } of stuck) {
      const [job] = await sweeper.findJobs(queue, { id });
      expect(job).toMatchObject({ state: "completed", retryCount: 1 });
    }
    for (const queue of WORKED) {
      const left = (await sweeper.findJobs<{ kind?: string }>(queue)).filter(
        (job) => job.state !== "completed",
      );
      // Only Google's status polls are left, and none of them is due.
      expect(left.every((job) => job.state === "created" && job.data.kind === "poll")).toBe(true);
      expect(left).toHaveLength(queue === "conversion-google" ? CONTACTS : 0);
    }
    expect(upserts).toHaveLength(CONTACTS);
    // Once each at the destinations, by the fakes' count and by the ledger's.
    expect(world.meta.requests).toHaveLength(CONTACTS);
    expect(world.google.ingests.filter((i) => !i.validateOnly)).toHaveLength(CONTACTS);
    const events = await world.prisma.conversionEvent.findMany({
      where: { lead: { hubspotPortalId: world.portalId } },
      include: { deliveryStatuses: true },
    });
    expect(events).toHaveLength(CONTACTS);
    const states = events.flatMap((e) =>
      e.deliveryStatuses.map((s) => `${s.destination}:${s.state}`),
    );
    // Microsoft and TikTok aren't configured in this world, so their jobs end as policy outcomes.
    expect(new Set(states)).toEqual(
      new Set([
        "google:pending",
        "meta:accepted",
        "microsoft:not_sent_policy",
        "tiktok:not_sent_policy",
      ]),
    );
  }, 150_000);

  it("stops at its budget and leaves the rest for the next pass", async () => {
    for (let n = 0; n < 40; n++) {
      await producer.send(HUBSPOT_UPSERT_QUEUE, { n }, { singletonKey: `extra:${n}` });
    }
    const slow: QueueHandlers = { [HUBSPOT_UPSERT_QUEUE]: () => sleep(100) };
    const options = { queues, schema: isolated.schema };
    const first = isolated.boss("sweeper", { monitorIntervalSeconds: 1 });
    await first.start();
    const one = await sweepOnce(first, slow, { ...options, budgetSeconds: 1 });
    await first.stop({ timeout: 5_000 });
    expect(one.timedOut).toBe(true);
    expect(one.processed).toBeLessThan(40);
    const second = isolated.boss("sweeper", { monitorIntervalSeconds: 1 });
    await second.start();
    const two = await sweepOnce(second, slow, { ...options, budgetSeconds: 30 });
    expect(two.timedOut).toBe(false);
    const done = (await second.findJobs(HUBSPOT_UPSERT_QUEUE)).filter(
      (job) => job.state === "completed",
    );
    expect(done).toHaveLength(CONTACTS + 40);
  }, 60_000);
});

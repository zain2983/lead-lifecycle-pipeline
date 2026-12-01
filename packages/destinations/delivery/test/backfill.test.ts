import { loadEnv } from "@repo/core";
import { createPgPool } from "@repo/db";
import {
  APP_QUEUES,
  crmEventJobId,
  drainQueues,
  ensureQueues,
  CONVERSION_GOOGLE_QUEUE as GOOGLE,
  listDeadLettered,
  CONVERSION_META_QUEUE as META,
  CONVERSION_MICROSOFT_QUEUE as MICROSOFT,
  type PgBoss,
  poolDb,
  queueDefinitions,
  CONVERSION_RECORD_QUEUE as RECORD,
  CONVERSION_TIKTOK_QUEUE as TIKTOK,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backfill } from "../src/backfill.ts";
import { conversionHandlers } from "../src/handlers.ts";
import { startWorld, type World } from "./helpers.ts";

let world: World;
let isolated: IsolatedSchema;
let boss: PgBoss;

beforeAll(async () => {
  world = await startWorld();
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  boss = isolated.boss("sweeper");
  await boss.start();
  await ensureQueues(boss, queueDefinitions(immediateRetries(APP_QUEUES)));
});
afterAll(async () => {
  await isolated?.drop();
  await world?.close();
});

const run = (apply = false) =>
  backfill(world.prisma, boss, { since: new Date(0), portalId: world.portalId, apply });
/** Sends that are due now go on the queue; later ones (status polls) are left out. */
const handlers = () =>
  conversionHandlers({
    ...world.deps,
    log: () => {},
    schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
      if (startAfter <= world.clock.now) await boss.send(queue, data, { id, singletonKey });
    },
  });

describe("backfill", () => {
  it("is a dry run, then makes each missing job once, and delivers each event once", async () => {
    // Stored by the intake, but no job (as before Phase 10, when the router only logged).
    const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
    await world.change({ objectId: contact.id });
    await world.change({ objectId: contact.id, property: "email", value: "x" });

    const dry = await run();
    expect(dry.map((i) => [i.queue, i.action])).toEqual([[RECORD, "would_send"]]);
    expect(await boss.findJobs(RECORD)).toEqual([]);

    expect((await run(true)).map((i) => i.action)).toEqual(["sent"]);
    expect((await run(true)).map((i) => i.why)).toEqual(["its job is created"]);
    await drainQueues(boss, handlers(), { timeoutSeconds: 20 });
    expect(await run(true)).toEqual([]);
    expect(world.meta.requests).toHaveLength(1);
    expect(world.google.ingests.filter((i) => !i.validateOnly)).toHaveLength(1);
  });

  it("leaves a change with a job on a destination's queue, as queued before, to that job", async () => {
    const contact = world.seededContact(
      (l) => l.vertical === "b2b_saas",
      { email: "earlier@example.net" },
      8,
    );
    const job = await world.change({ objectId: contact.id });
    const id = crmEventJobId(META, job.dedupeKey);
    await boss.send(META, job, { id, singletonKey: `${contact.id}` });
    const [item] = await run(true);
    expect(item).toMatchObject({ queue: RECORD, action: "skip", why: "its job is created" });
    await boss.deleteJob(META, id);
    await world.prisma.crmEvent.delete({ where: { id: BigInt(job.crmEventId) } });
  });

  it("sends a recorded event to the destination that has no ledger row", async () => {
    const contact = world.seededContact((lead) => lead.vertical === "rehab");
    const job = await world.change({ objectId: contact.id });
    // Only Meta's job ran.
    const done = await world.run("meta", job);
    const items = await run(true);
    const missing = { source: "conversion_event", sourceId: done.conversionEventId };
    expect(items).toMatchObject(
      [GOOGLE, MICROSOFT, TIKTOK].map((queue) => ({ queue, ...missing })),
    );
    await drainQueues(boss, handlers(), { timeoutSeconds: 20 });
    expect(await run(true)).toEqual([]);
    const { status } = await world.rows(done.conversionEventId as string);
    expect(status.map((s) => s.destination)).toEqual(["google", "meta", "microsoft", "tiktok"]);
  });

  it("leaves a failed job to replay, and the console's list shows why it failed", async () => {
    const contact = world.seededContact(
      (l) => l.vertical === "b2b_saas",
      { email: "blocked@example.net" },
      7,
    );
    await world.change({ objectId: contact.id });
    await run(true);
    world.hubspot.failNext({ path: /./ }, { status: 403, body: { status: "error" } });
    await drainQueues(boss, { [RECORD]: handlers()[RECORD] as never }, { timeoutSeconds: 20 });
    const again = await run(true);
    expect(again.find((i) => i.queue === RECORD)?.why).toBe("its job is failed");

    const pool = createPgPool(loadEnv(["database"]).DATABASE_URL, { max: 1 });
    try {
      const [row] = await listDeadLettered(poolDb(pool), { schema: isolated.schema });
      // No retry was spent on it.
      expect(row).toMatchObject({
        queue: RECORD,
        errorClass: "config",
        errorName: "PermanentJobError",
        retries: 0,
        blocking: true,
        kind: "crm_change",
      });
      expect(row?.errorMessage).toContain("403");
    } finally {
      await pool.end();
    }
  });
});

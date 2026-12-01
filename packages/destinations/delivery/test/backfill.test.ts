import { loadEnv } from "@repo/core";
import { createPgPool } from "@repo/db";
import {
  APP_QUEUES,
  drainQueues,
  ensureQueues,
  CONVERSION_GOOGLE_QUEUE as GOOGLE,
  listDeadLettered,
  CONVERSION_META_QUEUE as META,
  CONVERSION_MICROSOFT_QUEUE as MICROSOFT,
  type PgBoss,
  poolDb,
  queueDefinitions,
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
const handlers = () =>
  conversionHandlers({ ...world.deps, log: () => {}, schedule: async () => {} });

describe("backfill", () => {
  it("is a dry run, then makes each missing job once, and delivers each event once", async () => {
    // Stored by the intake, but no job (as before Phase 10, when the router only logged).
    const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
    await world.change({ objectId: contact.id });
    await world.change({ objectId: contact.id, property: "email", value: "x" });

    const dry = await run();
    expect(dry.map((i) => [i.queue, i.action])).toEqual([
      [GOOGLE, "would_send"],
      [META, "would_send"],
      [MICROSOFT, "would_send"],
      [TIKTOK, "would_send"],
    ]);
    expect(await boss.findJobs(META)).toEqual([]);

    expect((await run(true)).map((i) => i.action)).toEqual(["sent", "sent", "sent", "sent"]);
    expect((await run(true)).map((i) => i.why)).toEqual(Array(4).fill("its job is created"));
    await drainQueues(boss, handlers(), { timeoutSeconds: 20 });
    expect(await run(true)).toEqual([]);
    expect(world.meta.requests).toHaveLength(1);
    expect(world.google.ingests.filter((i) => !i.validateOnly)).toHaveLength(1);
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
    await drainQueues(boss, { [META]: handlers()[META] as never }, { timeoutSeconds: 20 });
    const again = await run(true);
    expect(again.find((i) => i.queue === META)?.why).toBe("its job is failed");

    const pool = createPgPool(loadEnv(["database"]).DATABASE_URL, { max: 1 });
    try {
      const [row] = await listDeadLettered(poolDb(pool), { schema: isolated.schema });
      // No retry was spent on it.
      expect(row).toMatchObject({
        queue: META,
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

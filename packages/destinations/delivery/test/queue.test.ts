import { loadEnv } from "@repo/core";
import {
  APP_QUEUES,
  CONVERSION_RECORD_QUEUE,
  conversionJobKey,
  drainQueues,
  ensureQueues,
  type PgBoss,
  queueDefinitions,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversionHandlers } from "../src/handlers.ts";
import { startWorld, type World } from "./helpers.ts";

// The handlers on the real queue definitions (key_strict_fifo, held on dead-letter), in a pg-boss schema
// of their own.
let world: World;
let isolated: IsolatedSchema;
let boss: PgBoss;

beforeAll(async () => {
  world = await startWorld();
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  boss = isolated.boss();
  await boss.start();
  await ensureQueues(boss, queueDefinitions(APP_QUEUES));
});
afterAll(async () => {
  await isolated?.drop();
  await world?.close();
});

describe("on the queues", () => {
  it("delivers from a crm_change job, and its delayed poll holds nobody's later jobs", async () => {
    const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
    const handlers = conversionHandlers({
      ...world.deps,
      schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
        // The test clock is not the database's: keep the same distance from now. A job due now gets no
        // startAfter at all: stamped with this process's clock it can land a few ms ahead of the database's
        // (the container's clock lags), so it is not ready when drain() looks and drain() does not wait.
        const delay = startAfter.getTime() - world.clock.now.getTime();
        await boss.send(queue, data, {
          id,
          singletonKey,
          ...(delay > 0 ? { startAfter: new Date(Date.now() + delay) } : {}),
        });
      },
    });
    const send = async (value: string) => {
      const job = await world.change({ objectId: contact.id, value });
      const singletonKey = conversionJobKey(world.portalId, "contact", contact.id);
      await boss.send(CONVERSION_RECORD_QUEUE, job, { singletonKey });
    };
    await send("salesqualifiedlead");
    const first = await drainQueues(boss, handlers, { timeoutSeconds: 20 });
    // The change is recorded and fanned out, then sent to the two destinations that are configured.
    expect(first).toMatchObject({ processed: 3, failed: 0 });
    // The same contact's next change runs while the first one's status check is still 30 minutes away.
    await send("marketingqualifiedlead");
    const second = await drainQueues(boss, handlers, { timeoutSeconds: 20 });
    expect(second).toMatchObject({ processed: 3, failed: 0 });

    const waiting = (await boss.findJobs<{ kind: string }>("conversion-google")).filter(
      (job) => job.state === "created",
    );
    expect(waiting.map((job) => job.data.kind)).toEqual(["poll", "poll"]);
    expect(world.google.ingests.filter((i) => !i.validateOnly)).toHaveLength(2);
    expect(world.meta.requests).toHaveLength(2);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertDrainableAfterResponse } from "../src/drain.ts";
import { SESSION_POOL_MAX, SESSION_POOLER_LIMIT } from "../src/pools.ts";
import {
  ALL_QUEUES,
  APP_QUEUES,
  CONVERSION_QUEUES,
  ensureQueues,
  HUBSPOT_UPSERT_QUEUE,
  QueueDefinitionError,
  TRIAGE_QUEUE,
} from "../src/queues.ts";
import { assertLocalDatabase, resetLocalQueues } from "../src/reset.ts";
import { createIsolatedSchema, type IsolatedSchema } from "../src/testing.ts";
import { databaseUrl } from "./helpers.ts";

let isolated: IsolatedSchema;
beforeAll(async () => {
  isolated = await createIsolatedSchema(databaseUrl());
});
afterAll(async () => {
  await isolated?.drop();
});

describe("the app's queues, as pg-boss stores them", () => {
  it("creates every queue and its dead-letter queue, and a second run changes nothing", async () => {
    const boss = isolated.boss();
    await boss.start();
    const first = await ensureQueues(boss);
    expect(first.created).toEqual(ALL_QUEUES.map((queue) => queue.name));
    expect(await ensureQueues(boss)).toEqual({ created: [], updated: [] });

    const stored = new Map((await boss.getQueues()).map((queue) => [queue.name, queue]));
    for (const name of [TRIAGE_QUEUE, ...CONVERSION_QUEUES, HUBSPOT_UPSERT_QUEUE]) {
      expect(stored.get(name)).toMatchObject({
        policy: "key_strict_fifo",
        retryLimit: 8,
        retryBackoff: true,
        retryDelay: 30,
        retryDelayMax: 3600,
        retentionSeconds: 90 * 86_400,
        deadLetter: `${name}-dlq`,
      });
      expect(stored.get(`${name}-dlq`)).toMatchObject({
        policy: "standard",
        retentionSeconds: 90 * 86_400,
      });
    }
    expect(stored.get(TRIAGE_QUEUE)).toMatchObject({
      expireInSeconds: 600,
      heartbeatSeconds: 90,
    });
    for (const name of [...CONVERSION_QUEUES, HUBSPOT_UPSERT_QUEUE]) {
      expect(stored.get(name)?.expireInSeconds).toBe(120);
      // A hold must outlast pg-boss's default 7-day deletion of failed jobs.
      expect(stored.get(name)?.deleteAfterSeconds).toBe(90 * 86_400);
    }
  });

  it("updates a queue whose options changed", async () => {
    const boss = isolated.boss();
    await boss.start();
    await boss.updateQueue(TRIAGE_QUEUE, { retryLimit: 2, heartbeatSeconds: null });
    expect(await ensureQueues(boss)).toEqual({
      created: [],
      updated: [{ name: TRIAGE_QUEUE, options: ["retryLimit", "heartbeatSeconds"] }],
    });
    expect(await boss.getQueue(TRIAGE_QUEUE)).toMatchObject({
      retryLimit: 8,
      heartbeatSeconds: 90,
    });
  });

  it("refuses a policy it can't change, before changing anything, and reset-local fixes it", async () => {
    const boss = isolated.boss();
    await boss.start();
    // Phase 3's triage: default options.
    await boss.deleteQueue(TRIAGE_QUEUE);
    await boss.createQueue(TRIAGE_QUEUE);
    await boss.send(TRIAGE_QUEUE, { n: 1 });
    await boss.updateQueue(HUBSPOT_UPSERT_QUEUE, { retryLimit: 1 });

    await expect(ensureQueues(boss)).rejects.toThrow(QueueDefinitionError);
    await expect(ensureQueues(boss)).rejects.toThrow(
      /queue "triage" has policy "standard", wanted "key_strict_fifo".*deleteQueue in local or test DBs.*migration step in hosted/,
    );
    expect((await boss.getQueue(HUBSPOT_UPSERT_QUEUE))?.retryLimit).toBe(1);

    const options = { schema: isolated.schema };
    const dryRun = await resetLocalQueues(databaseUrl(), { ...options, dryRun: true });
    expect(dryRun.deleted).toEqual([{ queue: TRIAGE_QUEUE, jobs: 1 }]);
    expect((await boss.getQueue(TRIAGE_QUEUE))?.policy).toBe("standard");

    const reset = await resetLocalQueues(databaseUrl(), options);
    expect(reset.deleted).toEqual([{ queue: TRIAGE_QUEUE, jobs: 1 }]);
    expect(reset.created).toEqual([TRIAGE_QUEUE]);
    expect(reset.updated).toEqual([{ name: HUBSPOT_UPSERT_QUEUE, options: ["retryLimit"] }]);
    // A new instance: this one cached the old queue.
    const after = isolated.boss();
    await after.start();
    expect((await after.getQueue(TRIAGE_QUEUE))?.policy).toBe("key_strict_fifo");

    const all = await resetLocalQueues(databaseUrl(), { ...options, all: true });
    expect(all.deleted).toHaveLength(ALL_QUEUES.length);
    expect(all.created).toHaveLength(ALL_QUEUES.length);
  });

  it("reset-local refuses anything but this machine, without echoing the URL", () => {
    for (const url of [
      "postgresql://u:secret@pooler.example.test:5432/postgres",
      "postgresql://u:secret@localhost:5432/postgres?host=pooler.example.test",
    ]) {
      expect(() => assertLocalDatabase(url)).toThrow(/isn't on localhost/);
      expect(() => assertLocalDatabase(url)).not.toThrow(/secret/);
    }
    expect(() => assertLocalDatabase("postgresql://app:app@127.0.0.1:5433/x")).not.toThrow();
  });
});

describe("limits", () => {
  it("lets after() drain no app queue yet: none is DB-only", () => {
    const handler = async () => {};
    for (const { name, options } of APP_QUEUES) {
      for (const queue of [name, options.deadLetter]) {
        expect(() => assertDrainableAfterResponse({ [queue]: handler })).toThrow(/DB-only/);
      }
    }
    expect(() => assertDrainableAfterResponse({})).not.toThrow();
  });

  it("keeps the session-pooler pools together under Supabase's limit", () => {
    const total = Object.values(SESSION_POOL_MAX).reduce((sum, max) => sum + max, 0);
    expect(total).toBeLessThan(SESSION_POOLER_LIMIT);
  });
});

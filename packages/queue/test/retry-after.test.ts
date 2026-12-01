import type { PgBoss } from "pg-boss";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drainQueues } from "../src/drain.ts";
import {
  CONVERSION_META_QUEUE,
  contactKey,
  ensureQueues,
  queueDefinitions,
} from "../src/queues.ts";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "../src/testing.ts";
import { databaseUrl } from "./helpers.ts";

// A failure that names a wait (`Retry-After`): the retry comes no sooner, whatever the queue's backoff says.
const queue = CONVERSION_META_QUEUE;
const key = contactKey(900000001, 610000000001);
let isolated: IsolatedSchema;
let boss: PgBoss;

async function start(queues = immediateRetries()) {
  await ensureQueues(boss, queueDefinitions(queues));
}
beforeEach(async () => {
  isolated = await createIsolatedSchema(databaseUrl());
  boss = isolated.boss("sweeper");
  await boss.start();
});
afterEach(async () => {
  await isolated?.drop();
});

const asking = (retryAfterMs: number) => Object.assign(new Error("slow down"), { retryAfterMs });
const run = async (error: Error) => {
  let attempts = 0;
  await drainQueues(
    boss,
    {
      [queue]: async () => {
        attempts++;
        throw error;
      },
    },
    { timeoutSeconds: 5 },
  );
  return attempts;
};
const job = async (id: string) => (await boss.findJobs(queue, { id }))[0];

describe("a failure with a Retry-After", () => {
  it.each([
    ["its own", asking(600_000)],
    ["its cause's", new Error("wrapped", { cause: asking(600_000) })],
  ])("is retried no sooner than %s wait, and still holds its contact", async (_name, error) => {
    await start();
    const id = (await boss.send(queue, {}, { singletonKey: key })) as string;
    const next = (await boss.send(queue, {}, { singletonKey: key })) as string;
    const before = Date.now();
    // Retries are immediate on these queues: without the wait it would run all nine attempts at once.
    expect(await run(error)).toBe(1);
    const failed = await job(id);
    expect(failed).toMatchObject({ state: "retry", retryCount: 0 });
    expect(failed?.startAfter.getTime()).toBeGreaterThanOrEqual(before + 600_000);
    expect(failed?.output).toMatchObject({ message: expect.stringContaining("") });
    expect((await job(next))?.state).toBe("created");
  });

  it("keeps the queue's backoff when that is longer", async () => {
    const slow = immediateRetries().map((q) => ({
      ...q,
      options: { ...q.options, retryDelay: 3_600, retryBackoff: false },
    }));
    await start(slow);
    const id = (await boss.send(queue, {}, { singletonKey: key })) as string;
    const before = Date.now();
    await run(asking(10_000));
    expect((await job(id))?.startAfter.getTime()).toBeGreaterThan(before + 3_000_000);
  });

  it("dead-letters a job with no retry left", async () => {
    await start();
    const id = (await boss.send(queue, {}, { singletonKey: key, retryLimit: 0 })) as string;
    await run(asking(600_000));
    expect((await job(id))?.state).toBe("failed");
    expect(await boss.findJobs(`${queue}-dlq`)).toHaveLength(1);
  });
});

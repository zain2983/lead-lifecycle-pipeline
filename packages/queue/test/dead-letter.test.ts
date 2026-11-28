import type { PgBoss } from "pg-boss";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findBlockedKeys, releaseDeadLettered } from "../src/dead-letter.ts";
import { inspectQueues } from "../src/inspect.ts";
import {
  APP_QUEUES,
  CONVERSION_META_QUEUE,
  contactKey,
  ensureQueues,
  queueDefinitions,
  TRIAGE_QUEUE,
} from "../src/queues.ts";
import { planReplay, replayDeadLettered } from "../src/replay.ts";
import { sweepOnce } from "../src/sweep.ts";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "../src/testing.ts";
import { databaseUrl, drainAll, failPoison } from "./helpers.ts";

// PLAN Phase 4.5, on real Postgres: the app's queues with their real options (retries made immediate).
const queues = immediateRetries();
const key = contactKey(900000001, 610000000001);
const otherKey = contactKey(900000001, 610000000002);
const since = new Date(0);

let isolated: IsolatedSchema;
let boss: PgBoss;
let options: { schema: string; queues: typeof queues };

beforeEach(async () => {
  isolated = await createIsolatedSchema(databaseUrl());
  boss = isolated.boss("sweeper");
  await boss.start();
  await ensureQueues(boss, queueDefinitions(queues));
  options = { schema: isolated.schema, queues };
});
afterEach(async () => {
  await isolated?.drop();
});

async function send(queue: string, data: object, singletonKey = key): Promise<string> {
  const id = await boss.send(queue, data, { singletonKey });
  if (!id) throw new Error("not sent");
  return id;
}
const job = async (queue: string, id: string) => (await boss.findJobs(queue, { id }))[0];

describe("a poison message", () => {
  it.each(APP_QUEUES.map((queue) => queue.name))(
    "on %s goes to the dead-letter queue after its 8 retries",
    async (queue) => {
      const id = await send(queue, { poison: true });
      const attempts = await drainAll(boss, queue, failPoison);
      expect(attempts).toEqual(Array(9).fill(id));

      expect(await job(queue, id)).toMatchObject({ state: "failed", retryCount: 8 });
      const dead = await boss.findJobs(`${queue}-dlq`);
      expect(dead).toHaveLength(1);
      expect(dead[0]).toMatchObject({
        sourceName: queue,
        sourceId: id,
        sourceRetryCount: 8,
        singletonKey: key,
        data: { poison: true },
      });
    },
  );
});

describe("retry backoff with the real options", () => {
  it("waits 30 to 60 s after the first failure", async () => {
    await ensureQueues(boss, queueDefinitions(APP_QUEUES));
    const id = await send(TRIAGE_QUEUE, { poison: true });
    const [fetched] = await boss.fetch(TRIAGE_QUEUE);
    if (!fetched) throw new Error("not fetched");
    const failedAt = Date.now();
    await boss.fail(TRIAGE_QUEUE, fetched, { message: "poison" });
    const retry = await job(TRIAGE_QUEUE, id);
    expect(retry?.state).toBe("retry");
    const seconds = ((retry?.startAfter.getTime() ?? 0) - failedAt) / 1000;
    // A second of slack either way for the difference between this clock and the database's.
    expect(seconds).toBeGreaterThan(29);
    expect(seconds).toBeLessThan(61);
  });
});

describe("after a dead-letter, the contact's next event", () => {
  it("is held on a conversion queue and released on triage", async () => {
    const results: Record<string, { next: string; ran: string[] }> = {};
    for (const queue of [TRIAGE_QUEUE, CONVERSION_META_QUEUE]) {
      await send(queue, { poison: true });
      const next = await send(queue, { step: 2 });
      const other = await send(queue, { step: 1 }, otherKey);
      const ran = await drainAll(boss, queue, failPoison);
      // Other contacts aren't held up.
      expect(ran).toContain(other);
      expect(ran).not.toContain(next);
      expect(await boss.getBlockedKeys(queue)).toEqual([key]);
      results[queue] = { next, ran };
    }

    const { released, kept } = await releaseDeadLettered(boss, queues, options);
    expect(released.map((b) => [b.queue, b.key])).toEqual([[TRIAGE_QUEUE, key]]);
    expect(kept).toEqual([]);

    // Triage: released, so the next event runs. The payload stays in the dead-letter queue.
    expect(await boss.getBlockedKeys(TRIAGE_QUEUE)).toEqual([]);
    expect(await drainAll(boss, TRIAGE_QUEUE, failPoison)).toEqual([results[TRIAGE_QUEUE]?.next]);
    expect(await boss.findJobs(`${TRIAGE_QUEUE}-dlq`)).toHaveLength(1);

    // Conversions: held. getBlockedKeys() shows the held contact and nothing runs.
    expect(await boss.getBlockedKeys(CONVERSION_META_QUEUE)).toEqual([key]);
    expect(await drainAll(boss, CONVERSION_META_QUEUE, failPoison)).toEqual([]);
    const next = results[CONVERSION_META_QUEUE]?.next ?? "";
    expect((await job(CONVERSION_META_QUEUE, next))?.state).toBe("created");
    expect(await findBlockedKeys(boss, queues)).toEqual([
      expect.objectContaining({ queue: CONVERSION_META_QUEUE, key, onDeadLetter: "hold" }),
    ]);
  });

  it("is never released when no dead-letter copy holds the failed job's payload", async () => {
    const id = await send(TRIAGE_QUEUE, { poison: true });
    await drainAll(boss, TRIAGE_QUEUE, failPoison);
    await boss.deleteAllJobs(`${TRIAGE_QUEUE}-dlq`);
    const result = await releaseDeadLettered(boss, queues, options);
    expect(result.released).toEqual([]);
    expect(result.kept.map((b) => b.jobId)).toEqual([id]);
    expect((await job(TRIAGE_QUEUE, id))?.state).toBe("failed");
  });
});

describe("the sweeper", () => {
  it("never works triage, releases its held contacts, and reports the keys still held", async () => {
    await expect(
      sweepOnce(boss, { [TRIAGE_QUEUE]: async () => {} }, { budgetSeconds: 5, ...options }),
    ).rejects.toThrow(/local worker/);

    // A held contact on each kind of queue, and a triage event waiting behind one of them.
    await send(TRIAGE_QUEUE, { poison: true });
    const waiting = await send(TRIAGE_QUEUE, { step: 2 });
    await send(CONVERSION_META_QUEUE, { poison: true });
    await drainAll(boss, TRIAGE_QUEUE, failPoison);
    await drainAll(boss, CONVERSION_META_QUEUE, failPoison);

    const ran: string[] = [];
    const handler = async ({ name }: { name: string }) => void ran.push(name);
    // Even a sweeper given a handler for every other queue leaves triage and the dead-letter queues.
    const summary = await sweepOnce(
      boss,
      { [CONVERSION_META_QUEUE]: handler },
      { budgetSeconds: 10, ...options },
    );
    expect(summary.skipped).toContainEqual({
      name: TRIAGE_QUEUE,
      reason: "triage: local worker only",
    });
    expect(summary.skipped).toContainEqual({
      name: `${TRIAGE_QUEUE}-dlq`,
      reason: "dead-letter queue: pnpm ops replay",
    });
    expect(summary.released.map((b) => b.queue)).toEqual([TRIAGE_QUEUE]);
    expect(summary.blocked.map((b) => [b.queue, b.key])).toEqual([[CONVERSION_META_QUEUE, key]]);
    expect(ran).toEqual([]);
    expect(await job(TRIAGE_QUEUE, waiting)).toMatchObject({ state: "created", retryCount: 0 });
  });
});

describe("replay", () => {
  it("retries a held job in place: same id and creation time, still ahead of the waiting one", async () => {
    const queue = CONVERSION_META_QUEUE;
    const first = await send(queue, { poison: true, occurredAt: "2026-11-29T00:00:00Z" });
    const second = await send(queue, { step: 2 });
    await drainAll(boss, queue, failPoison);
    const before = await job(queue, first);

    const planned = await planReplay(boss, queue, { since, ...options });
    expect(planned).toMatchObject([{ jobId: first, key, action: "retry_in_place" }]);
    expect(await job(queue, first)).toMatchObject({ state: "failed" }); // planning changes nothing

    const done = await replayDeadLettered(boss, queue, { since, ...options });
    expect(done).toMatchObject([{ jobId: first, action: "retry_in_place" }]);
    expect(await job(queue, first)).toMatchObject({
      state: "retry",
      createdOn: before?.createdOn,
      data: before?.data,
      retryCount: 8,
      retryLimit: 9,
    });
    expect(await boss.findJobs(`${queue}-dlq`)).toEqual([]);
    expect(await replayDeadLettered(boss, queue, { since, ...options })).toEqual([]);

    // The cause is fixed: the replayed job runs first, then the one that waited.
    expect(await drainAll(boss, queue, () => ({ ok: true }))).toEqual([first, second]);
    expect(await boss.getBlockedKeys(queue)).toEqual([]);
  });

  it("dead-letters a replayed job again if its one extra attempt fails", async () => {
    const queue = CONVERSION_META_QUEUE;
    const id = await send(queue, { poison: true });
    await drainAll(boss, queue, failPoison);
    await replayDeadLettered(boss, queue, { since, ...options });
    expect(await drainAll(boss, queue, failPoison)).toEqual([id]);
    expect(await job(queue, id)).toMatchObject({ state: "failed", retryCount: 9 });
    expect(await boss.findJobs(`${queue}-dlq`)).toHaveLength(1);
  });

  it("sends released triage jobs again under their original ids, oldest first", async () => {
    const first = await send(TRIAGE_QUEUE, { poison: true, n: 1 });
    await drainAll(boss, TRIAGE_QUEUE, failPoison);
    await releaseDeadLettered(boss, queues, options);
    const second = await send(TRIAGE_QUEUE, { poison: true, n: 2 });
    await drainAll(boss, TRIAGE_QUEUE, failPoison);
    await releaseDeadLettered(boss, queues, options);
    const originals = await boss.findJobs(`${TRIAGE_QUEUE}-dlq`);

    const done = await replayDeadLettered(boss, TRIAGE_QUEUE, { since, ...options });
    expect(done.map((item) => [item.jobId, item.action])).toEqual([
      [first, "resend"],
      [second, "resend"],
    ]);
    expect(done[0]?.originalCreatedOn).toEqual(originals[0]?.sourceCreatedOn);
    expect(await boss.findJobs(`${TRIAGE_QUEUE}-dlq`)).toEqual([]);
    const resent = await job(TRIAGE_QUEUE, first);
    expect(resent).toMatchObject({
      state: "created",
      singletonKey: key,
      retryCount: 0,
      retryLimit: 8,
      data: { poison: true, n: 1 },
    });
    // What pg-boss can't keep: the row is new.
    expect(resent?.createdOn.getTime()).toBeGreaterThan(done[0]?.originalCreatedOn.getTime() ?? 0);
    expect(await drainAll(boss, TRIAGE_QUEUE, () => ({}))).toEqual([first, second]);
  });

  it("takes only what was dead-lettered since the given time, and rejects an unknown queue", async () => {
    await send(TRIAGE_QUEUE, { poison: true });
    await drainAll(boss, TRIAGE_QUEUE, failPoison);
    const later = new Date(Date.now() + 60_000);
    expect(await replayDeadLettered(boss, TRIAGE_QUEUE, { ...options, since: later })).toEqual([]);
    expect(await boss.findJobs(`${TRIAGE_QUEUE}-dlq`)).toHaveLength(1);
    await expect(planReplay(boss, "triage-dlq", { since, ...options })).rejects.toThrow(
      /unknown queue/,
    );
  });

  it("retries a failed job whose dead-letter copy is gone", async () => {
    const queue = CONVERSION_META_QUEUE;
    const id = await send(queue, { poison: true });
    await drainAll(boss, queue, failPoison);
    await boss.deleteAllJobs(`${queue}-dlq`);
    expect(await replayDeadLettered(boss, queue, { since, ...options })).toMatchObject([
      { jobId: id, action: "retry_in_place" },
    ]);
    expect((await job(queue, id))?.state).toBe("retry");
  });
});

describe("inspectQueues", () => {
  it("counts jobs by state, the oldest waiting age, the dead-letter size and the held keys", async () => {
    const empty = await inspectQueues(boss, options);
    expect(empty.healthy).toBe(true);
    expect(empty.queues.map((q) => q.queue)).toEqual(APP_QUEUES.map((q) => q.name));

    const queue = CONVERSION_META_QUEUE;
    const id = await send(queue, { poison: true });
    await send(queue, { step: 2 });
    await drainAll(boss, queue, failPoison);
    await boss.createQueue("leftover");
    const report = await inspectQueues(boss, options);
    const meta = report.queues.find((q) => q.queue === queue);
    expect(meta).toMatchObject({
      states: { created: 1, failed: 1, active: 0 },
      deadLetterSize: 1,
      blocked: [{ key, jobId: id }],
      problems: ["1 dead-lettered", "1 blocked key(s)"],
    });
    expect(meta?.oldestWaitingSeconds).toBeGreaterThanOrEqual(0);
    expect(report.healthy).toBe(false);
    expect(report.other).toEqual(["leftover"]);
  });
});

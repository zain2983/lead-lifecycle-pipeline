import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { loadEnv } from "@repo/core";
import { createPgPool } from "@repo/db";
import {
  conversionJobKey,
  drainQueues,
  ensureQueues,
  CONVERSION_GOOGLE_QUEUE as GOOGLE,
  CONVERSION_META_QUEUE as META,
  type PgBoss,
  type QueueHandlers,
  queueDefinitions,
  replayDeadLettered,
  sweepOnce,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { conversionHandlers } from "../src/handlers.ts";
import { CLAIM_EXPIRES_MS } from "../src/ledger.ts";
import { redeliver } from "../src/redeliver.ts";
import { startWorld, type World } from "./helpers.ts";

/**
 * The chaos suite (PLAN Phase 11.3): real Postgres and pg-boss, the app's queue definitions (with
 * immediate retries), the real handlers and ledger, and fake destinations. Every claim about what was
 * sent is checked against the ledger and against what the fakes received.
 */
const RETRIES = 2;
// The time limit is long on purpose. pg-boss's own worker enforces it: a child that took over 4 s from
// fetching the job to being killed (a slow CI runner) failed its own job into `retry`, and the test saw
// 'retry' where it expected 'active'. A dead claim is aged in SQL instead (`expireDeadClaim`).
const TIME_LIMIT_SECONDS = 600;
const queues = immediateRetries().map((queue) => ({
  ...queue,
  options: { ...queue.options, retryLimit: RETRIES, expireInSeconds: TIME_LIMIT_SECONDS },
}));
const since = new Date(0);

let world: World;
let isolated: IsolatedSchema;
let boss: PgBoss;
let handlers: QueueHandlers;
let child: ChildProcess | undefined;

beforeEach(async () => {
  world = await startWorld();
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  boss = isolated.boss("sweeper", { monitorIntervalSeconds: 1 });
  await boss.start();
  await ensureQueues(boss, queueDefinitions(queues));
  handlers = conversionHandlers({
    ...world.deps,
    log: () => {},
    schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
      // The test clock is not the database's: keep the same distance from now.
      const delay = Math.max(0, startAfter.getTime() - world.clock.now.getTime());
      await boss.send(queue, data, {
        id,
        singletonKey,
        startAfter: new Date(Date.now() + delay),
      });
    },
  });
});
afterEach(async () => {
  child?.kill("SIGKILL");
  child = undefined;
  await isolated?.drop();
  await world?.close();
});

const contact = () => world.seededContact((lead) => lead.vertical === "b2b_saas");

/** Enqueue one CRM change on the given queues, as the intake does. */
async function enqueue(
  objectId: bigint,
  change: { value?: string; occurredAt?: Date } = {},
  on: string[] = [META],
) {
  const job = await world.change({ objectId, ...change });
  const singletonKey = conversionJobKey(world.portalId, "contact", objectId);
  for (const queue of on) await boss.send(queue, job, { singletonKey });
  return job;
}
const drain = (only: string[] = [META]) =>
  drainQueues(boss, Object.fromEntries(only.map((q) => [q, handlers[q] as never])), {
    timeoutSeconds: 20,
  });

async function ledger() {
  const events = await world.prisma.conversionEvent.findMany({
    where: { lead: { hubspotPortalId: world.portalId } },
    include: {
      deliveryStatuses: { orderBy: { destination: "asc" } },
      deliveryAttempts: { orderBy: { id: "asc" } },
    },
    orderBy: { eventTime: "asc" },
  });
  return events;
}
const only = async () => {
  const events = await ledger();
  expect(events).toHaveLength(1);
  return events[0] as (typeof events)[number];
};
const deadLetters = async (queue = META) => (await boss.findJobs(`${queue}-dlq`)).length;

describe("out-of-order webhooks", () => {
  it("records each action once, at the time it happened, whatever order they arrive in", async () => {
    const { id } = contact();
    const at = (hoursAgo: number) => new Date(world.clock.now.getTime() - hoursAgo * 3_600_000);
    // SQL happened after MQL, and arrives first.
    const sql = await enqueue(id, { value: "salesqualifiedlead", occurredAt: at(1) });
    await drain();
    await enqueue(id, { value: "marketingqualifiedlead", occurredAt: at(5) });
    await drain();
    // HubSpot delivers the first one again.
    await boss.send(META, sql, { singletonKey: conversionJobKey(world.portalId, "contact", id) });
    await drain();
    const events = await ledger();
    expect(events.map((e) => [e.action, e.eventTime])).toEqual([
      ["mql", at(5)],
      ["sql_accepted", at(1)],
    ]);
    for (const event of events) {
      expect(event.deliveryStatuses.map((s) => s.state)).toEqual(["accepted"]);
      expect(event.deliveryAttempts).toHaveLength(1);
    }
    expect(world.meta.requests).toHaveLength(2);
  });

  it("keeps the first-processed time when one action's two changes arrive reversed", async () => {
    const { id } = contact();
    const later = new Date(world.clock.now.getTime() - 3_600_000);
    const earlier = new Date(later.getTime() - 4 * 3_600_000);
    await enqueue(id, { occurredAt: later });
    await enqueue(id, { occurredAt: earlier });
    await drain();
    // A known limit (ADR 0002): once per lead, first processed wins, and a sent time is never rewritten.
    expect((await only()).eventTime).toEqual(later);
    expect(world.meta.requests).toHaveLength(1);
  });
});

describe("a worker killed mid-job", () => {
  /** Start a worker process, let it reach the destination, and SIGKILL it there. */
  async function killMidSend() {
    world.meta.failNext("hang");
    const settings = {
      schema: isolated.schema,
      hubspotUrl: world.hubspot.url,
      metaUrl: world.meta.url,
      now: world.clock.now.toISOString(),
    };
    child = spawn(process.execPath, ["--import", "tsx", "test/chaos-worker.ts"], {
      cwd: `${import.meta.dirname}/..`,
      env: { ...process.env, CHAOS_WORKER: JSON.stringify(settings) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const deadline = Date.now() + 20_000;
    while (world.meta.requests.length === 0) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error("the child never sent");
      await sleep(50);
    }
    const exited = new Promise((resolve) => child?.once("exit", (_, signal) => resolve(signal)));
    child.kill("SIGKILL");
    expect(await exited).toBe("SIGKILL");
  }
  /** The dead process's job has outlived its time limit, without waiting for it. */
  async function expireDeadClaim() {
    const pool = createPgPool(loadEnv(["database"]).DATABASE_URL, { max: 1 });
    try {
      const { rowCount } = await pool.query(
        `UPDATE ${isolated.schema}.job
            SET started_on = started_on - make_interval(secs => $1)
          WHERE name = $2 AND state = 'active'`,
        [TIME_LIMIT_SECONDS + 1, META],
      );
      expect(rowCount).toBe(1);
    } finally {
      await pool.end();
    }
  }
  /** The dead process's `sending` claim is older than the limit, by the database's clock. */
  const ageClaim = () =>
    world.prisma.$executeRaw`
      UPDATE delivery_status SET updated_at = updated_at - make_interval(secs => ${CLAIM_EXPIRES_MS / 1000 + 1})
       WHERE reason = 'sending'`;
  const sweep = () =>
    sweepOnce(
      boss,
      { [META]: handlers[META] as never },
      {
        budgetSeconds: 15,
        queues,
        schema: isolated.schema,
      },
    );

  it("is expired by the sweeper, waits out the dead claim, and resends the same event ID", async () => {
    const { id } = contact();
    await enqueue(id);
    await killMidSend();
    const [held] = await boss.findJobs(META);
    expect(held?.state).toBe("active");
    let event = await only();
    expect(event.deliveryStatuses[0]).toMatchObject({ state: "pending", reason: "sending" });
    expect(event.deliveryAttempts).toEqual([]);

    await expireDeadClaim(); // past the time limit (really 120 s)
    await ageClaim(); // past the dead claim (150 s) before the sweep
    const summary = await sweep();
    expect(summary).toMatchObject({ processed: 1, failed: 0 });
    event = await only();
    expect(event.deliveryStatuses[0]).toMatchObject({ state: "accepted" });
    // The killed send left no attempt; the platform saw the event twice and keeps one copy.
    expect(event.deliveryAttempts.map((a) => a.status)).toEqual(["accepted"]);
    expect(world.meta.requests.map((r) => r.data[0]?.event_id)).toEqual([
      event.eventId,
      event.eventId,
    ]);
    expect(world.meta.stored.size).toBe(1);
  }, 60_000);

  it("never calls the killed send unsent, even when a policy now forbids resending", async () => {
    const { id } = contact();
    await enqueue(id);
    await killMidSend();
    await expireDeadClaim();
    // Weeks later: too old for Meta to be sent again.
    await ageClaim();
    world.clock.now = new Date("2026-12-20T00:00:00Z");
    await sweep();
    const event = await only();
    expect(event.deliveryStatuses[0]).toMatchObject({
      state: "unknown",
      reason: "unknown; retry withheld: too_old",
    });
    expect(world.meta.requests).toHaveLength(1);
  }, 60_000);

  it("burns retries while the dead claim is fresh, and loses nothing", async () => {
    const { id } = contact();
    await enqueue(id);
    await killMidSend();
    await expireDeadClaim();
    await sweep(); // the clock has not moved: every retry finds the row busy
    expect(await deadLetters()).toBe(1);
    expect(world.meta.requests).toHaveLength(1);
    await ageClaim();
    await replayDeadLettered(boss, META, { since, queues, schema: isolated.schema });
    await drain();
    expect((await only()).deliveryStatuses[0]?.state).toBe("accepted");
  }, 60_000);
});

describe("a destination that times out or fails", () => {
  it("calls a timeout unknown, never rejected, to the dead letter and after it", async () => {
    for (let i = 0; i <= RETRIES; i++) world.meta.failNext("hang");
    await enqueue(contact().id);
    await drain();
    const event = await only();
    expect(await deadLetters()).toBe(1);
    expect(event.deliveryStatuses[0]?.state).toBe("unknown");
    expect(event.deliveryAttempts.map((a) => [a.status, a.errorClass, a.httpStatus])).toEqual(
      Array(RETRIES + 1).fill(["unknown", "transient", null]),
    );
  });

  it("calls an unanswered Google ingest unknown, never rejected", async () => {
    for (let i = 0; i <= RETRIES; i++) {
      // validateOnly passes, then the ingest is never answered.
      world.google.failNext("/v1/events:ingest", { status: 200, body: {} });
      world.google.failNext("/v1/events:ingest", "hang");
    }
    await enqueue(contact().id, {}, [GOOGLE]);
    await drain([GOOGLE]);
    const event = await only();
    expect(event.deliveryStatuses[0]?.state).toBe("unknown");
    expect(event.deliveryAttempts.filter((a) => a.status === "rejected")).toEqual([]);
    expect(await deadLetters(GOOGLE)).toBe(1);
  });

  it("delivers after a 500 and then a success", async () => {
    world.meta.failNext({ status: 500, body: { error: { code: 2 } } });
    await enqueue(contact().id);
    expect(await drain()).toMatchObject({ processed: 2, failed: 1 });
    const event = await only();
    expect(event.deliveryStatuses[0]?.state).toBe("accepted");
    expect(event.deliveryAttempts.map((a) => [a.httpStatus, a.status, a.errorClass])).toEqual([
      [500, "unknown", "transient"],
      [200, "accepted", null],
    ]);
    expect(await deadLetters()).toBe(0);
  });
});

describe("replaying the dead-letter queue twice", () => {
  const replay = (queue = META) =>
    replayDeadLettered(boss, queue, { since, queues, schema: isolated.schema });

  it("sends each event once more, and nothing the second time", async () => {
    const contacts = [contact(), world.seededContact((l) => l.vertical === "rehab")];
    for (let i = 0; i < contacts.length * (RETRIES + 1); i++) {
      world.meta.failNext({ status: 500, body: { error: { code: 2 } } });
    }
    for (const { id } of contacts) await enqueue(id);
    await drain();
    expect(await deadLetters()).toBe(2);
    const failedRequests = world.meta.requests.length;

    // Two operators at once, then once more after delivery.
    const [a, b] = await Promise.all([replay(), replay()]);
    expect([...a, ...b].filter((item) => item.action !== "skip")).toHaveLength(2);
    await drain();
    expect(await replay()).toEqual([]);
    await drain();

    const events = await ledger();
    for (const event of events) {
      expect(event.deliveryStatuses[0]?.state).toBe("accepted");
      expect(event.deliveryAttempts.filter((x) => x.status === "accepted")).toHaveLength(1);
    }
    expect(world.meta.requests.length - failedRequests).toBe(2);
    expect(await deadLetters()).toBe(0);
  });

  it("sends nothing for a row the ledger already has as accepted for processing", async () => {
    // The ingest is accepted; scheduling the status poll fails on every attempt.
    const broken = conversionHandlers({
      ...world.deps,
      log: () => {},
      schedule: async () => {
        throw new Error("queue unreachable");
      },
    });
    await enqueue(contact().id, {}, [GOOGLE]);
    await drainQueues(boss, { [GOOGLE]: broken[GOOGLE] as never }, { timeoutSeconds: 20 });
    expect(await deadLetters(GOOGLE)).toBe(1);
    await replay(GOOGLE);
    await drain([GOOGLE]);
    expect(await replay(GOOGLE)).toEqual([]);
    await drain([GOOGLE]);
    expect(world.google.ingests.filter((i) => !i.validateOnly)).toHaveLength(1);
    expect((await only()).deliveryAttempts.map((x) => x.mode)).toEqual(["validate_only", "ingest"]);
  });
});

describe("a rejected send, replayed after the fix", () => {
  const run = (apply: boolean) =>
    redeliver(world.prisma, boss, {
      destination: "meta",
      since,
      apply,
      errorClass: "auth",
      now: () => world.clock.now,
      // Only this world's event: the database is shared.
      conversionEventId: eventId,
    });
  let eventId: string;

  it("is dry-run by default, sends once when applied, and nothing on a second apply", async () => {
    world.meta.failNext({ status: 401, body: { error: { code: 190 } } });
    await enqueue(contact().id);
    await drain();
    let event = await only();
    eventId = event.id;
    expect(event.deliveryStatuses[0]?.state).toBe("rejected");
    // The job completed: there is nothing in the dead-letter queue to replay.
    expect(await deadLetters()).toBe(0);

    expect(await run(false)).toMatchObject([{ action: "would_reopen", errorClass: "auth" }]);
    expect((await only()).deliveryStatuses[0]?.state).toBe("rejected");
    expect(await drain()).toMatchObject({ processed: 0 });

    const both = await Promise.all([run(true), run(true)]);
    expect(both.flat().filter((item) => item.action === "reopened")).toHaveLength(1);
    await drain();
    expect(await run(true)).toEqual([]);
    await drain();
    event = await only();
    expect(event.deliveryStatuses[0]?.state).toBe("accepted");
    expect(event.deliveryAttempts.map((a) => a.status)).toEqual(["rejected", "accepted"]);
    expect(world.meta.requests).toHaveLength(2);
  });

  it("sends a Google row again after a processing refusal, with the same transactionId", async () => {
    world.google.willAnswer("FAILED");
    await enqueue(contact().id, {}, [GOOGLE]);
    await drain([GOOGLE]);
    const event = await only();
    const poll = (await boss.findJobs(GOOGLE)).find((j) => j.state === "created");
    world.clock.now = new Date(world.clock.now.getTime() + 30 * 60_000);
    await handlers[GOOGLE]?.(poll as never);
    expect((await only()).deliveryStatuses[0]?.state).toBe("rejected");
    const redo = () =>
      redeliver(world.prisma, boss, {
        destination: "google",
        since,
        apply: true,
        conversionEventId: event.id,
        now: () => world.clock.now,
      });
    expect(await redo()).toMatchObject([{ action: "reopened" }]);
    await drain([GOOGLE]);
    expect((await only()).deliveryStatuses[0]).toMatchObject({ reason: "processing" });
    expect(await redo()).toEqual([]);
    const ingests = world.google.ingests.filter((i) => !i.validateOnly);
    expect(ingests.map((i) => i.body.events?.[0]?.transactionId)).toEqual([
      event.eventId,
      event.eventId,
    ]);
  });
});

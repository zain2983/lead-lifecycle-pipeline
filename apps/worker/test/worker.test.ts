import { setTimeout as sleep } from "node:timers/promises";
import { loadEnv } from "@repo/core";
import { type PgBoss, type QueueHandlers, TRIAGE_QUEUE } from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema, immediateRetries } from "@repo/queue/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWorker, type Worker, type WorkerOptions } from "../src/worker.ts";

// The local worker on real Postgres, in a pg-boss schema of its own.
const queues = immediateRetries();
let isolated: IsolatedSchema;
let sender: PgBoss;
let worker: Worker | undefined;
let logged: Record<string, unknown>[];

beforeEach(async () => {
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  logged = [];
});
afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await isolated?.drop();
});

async function start(handlers: QueueHandlers, options: Partial<WorkerOptions> = {}) {
  worker = await startWorker({
    makeBoss: () => isolated.boss("worker"),
    handlers,
    log: (event) => void logged.push(event),
    queues,
    schema: isolated.schema,
    releaseIntervalSeconds: 0.2,
    pollSeconds: 0.5,
    ...options,
  });
  sender = isolated.boss();
  await sender.start();
  return worker;
}

const send = (data: object, singletonKey = "900000001:1") =>
  sender.send(TRIAGE_QUEUE, data, { singletonKey });
const state = async (id: string | null) =>
  (await sender.findJobs(TRIAGE_QUEUE, { id: id ?? "" }))[0]?.state;

async function until(check: () => unknown, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await sleep(100);
  }
}

describe("the local worker", () => {
  it("creates the queues, consumes triage, and releases a contact after a dead-letter", async () => {
    await start({
      [TRIAGE_QUEUE]: async (job) => {
        if ((job.data as { poison?: boolean }).poison) throw new Error("poison message");
      },
    });
    expect(logged.find((l) => l.msg === "worker ready")).toMatchObject({
      consuming: [TRIAGE_QUEUE],
      noHandlerYet: [
        "conversion-record",
        "conversion-google",
        "conversion-meta",
        "conversion-microsoft",
        "conversion-tiktok",
        "hubspot-upsert",
      ],
      listening: true,
    });
    const poison = await send({ poison: true });
    const next = await send({ step: 2 });
    // 9 attempts, one per poll, then the release pass.
    await until(async () => (await state(next)) === "completed", 30_000);
    expect(await state(poison)).toBeUndefined();
    expect(await sender.findJobs(`${TRIAGE_QUEUE}-dlq`)).toHaveLength(1);
    expect(logged).toContainEqual(
      expect.objectContaining({ msg: "released after dead-letter", jobId: poison }),
    );
  }, 40_000);

  it("works a backlog straight through, without a poll between jobs", async () => {
    const done: string[] = [];
    const ids: (string | null)[] = [];
    // The backlog is there before the worker is, as after the Mac was off. The poll is too slow to help.
    await startWorker({
      makeBoss: () => isolated.boss("worker"),
      handlers: {},
      log: () => {},
      queues,
      schema: isolated.schema,
    }).then((idle) => idle.stop());
    sender = isolated.boss();
    await sender.start();
    for (let step = 1; step <= 4; step++) ids.push(await send({ step }));
    worker = await startWorker({
      makeBoss: () => isolated.boss("worker"),
      handlers: { [TRIAGE_QUEUE]: async (job) => void done.push(job.id) },
      log: () => {},
      queues,
      schema: isolated.schema,
      pollSeconds: 30,
    });
    await until(() => done.length === 4, 5_000);
    expect(done).toEqual(ids);
  });

  it("finishes the running job before it stops, and takes no new one", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    const running = await start({
      [TRIAGE_QUEUE]: async (job) => {
        started.push(job.id);
        await gate;
      },
    });
    const first = await send({ step: 1 });
    await until(() => started.length === 1);
    let stopped = false;
    const stopping = running.stop().then(() => {
      stopped = true;
    });
    expect(running.stop()).toBeInstanceOf(Promise);
    const second = await send({ step: 2 }, "900000001:2");
    await sleep(500);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(await state(first)).toBe("completed");
    expect(await state(second)).toBe("created");
    expect(started).toEqual([first]);
  });

  it("restarts pg-boss when LISTEN fails to start, and goes on consuming", async () => {
    let instances = 0;
    const done: string[] = [];
    await start(
      { [TRIAGE_QUEUE]: async (job) => void done.push(job.id) },
      {
        listenRestartDelaysMs: [50, 50],
        makeBoss: () => {
          const boss = isolated.boss("worker");
          if (++instances === 1) {
            // What pg-boss emits when the LISTEN connection is dropped during start().
            const start = boss.start.bind(boss);
            boss.start = async () => {
              await start();
              boss.emit("warning", {
                message: "Failed to start LISTEN/NOTIFY listener. Continuing with polling only.",
                data: { type: "listen_notify_unavailable" },
              });
              return boss;
            };
          }
          return boss;
        },
      },
    );
    await until(() => logged.filter((l) => l.msg === "worker ready").length === 2);
    expect(logged.filter((l) => l.msg === "worker ready").map((l) => l.listening)).toEqual([
      false,
      true,
    ]);
    const id = await send({ step: 1 });
    await until(async () => (await state(id)) === "completed");
    expect(done).toEqual([id]);
    expect(instances).toBe(2);
  });
});

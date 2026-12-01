// One load-test worker process: the real local worker (`startWorker`) with the real handlers, built from
// the environment exactly as `conversions-worker.ts` builds them, pointed at the mock servers by base URL.
// It adds only counting. Prints one JSON line when ready and one with its counts when stopped.
// `node --import tsx src/load/worker-process.ts <workers per queue>`
import { errorText, loadEnv, logLine } from "@repo/core";
import { createPgPool, createPrismaClient } from "@repo/db";
import { createBoss, type QueueHandlers } from "@repo/queue";
import { conversionHandlersFromEnv } from "../conversions.ts";
import { hubspotUpsertHandlersFromEnv } from "../hubspot-upsert.ts";
import { startWorker, type Worker } from "../worker.ts";
import { assertLocalOnly } from "./env.ts";

/** The poll behind LISTEN in a load run (the local worker's is 10 s). */
const POLL_SECONDS = 1;
const concurrency = Number(process.argv[2] ?? 1);
const env = loadEnv(["database", "databaseDirect", "hubspotTokenRefresh", "hubspotApi"]);
assertLocalOnly(env.DATABASE_URL, env.DIRECT_URL, [
  env.HUBSPOT_API_BASE_URL,
  env.HUBSPOT_OAUTH_TOKEN_URL,
  process.env.META_GRAPH_BASE_URL ?? "",
  process.env.GADS_API_BASE_URL ?? "",
  process.env.GOOGLE_OAUTH_TOKEN_URL ?? "",
]);

/** Failed attempts, by queue and error class (or the error's name when it has none). */
const failures: Record<string, number> = {};
/** Distinct messages behind them, redacted, with digits removed so they group. */
const messages: Record<string, number> = {};
const add = (tally: Record<string, number>, key: string) => {
  tally[key] = (tally[key] ?? 0) + 1;
};

const pool = createPgPool(env.DATABASE_URL, {
  max: concurrency * 3 + 2,
  applicationName: "load:prisma",
});
const prisma = createPrismaClient(pool);
const transaction = { timeout: 20_000, maxWait: 10_000 };
// The handlers' own per-job lines are dropped: hundreds of thousands of them. Failures are counted below.
const log = () => {};
let worker: Worker | undefined;

const handlers: QueueHandlers = {
  ...conversionHandlersFromEnv({
    prisma,
    boss: () => {
      if (!worker) throw new Error("the worker is not started yet");
      return worker.boss();
    },
    transaction,
    log,
  }),
  ...hubspotUpsertHandlersFromEnv({ prisma, transaction, log }),
};
const counted: QueueHandlers = Object.fromEntries(
  Object.entries(handlers).map(([queue, handler]) => [
    queue,
    async (job) => {
      try {
        return await handler(job);
      } catch (error) {
        const { errorClass, name } = error as { errorClass?: string; name?: string };
        add(failures, `${queue}|${errorClass ?? name ?? "Error"}`);
        add(messages, errorText(error, 160).replace(/\d+/g, "N"));
        throw error;
      }
    },
  ]),
);

worker = await startWorker({
  makeBoss: () =>
    createBoss({
      mode: "worker",
      connectionString: env.DIRECT_URL,
      onError: (error) => console.error(logLine({ msg: "pg-boss", error: errorText(error) })),
    }),
  handlers: counted,
  concurrency,
  // The harness makes waiting jobs due with an UPDATE, which sends no NOTIFY: without a short poll the
  // workers would sleep through the worker's usual 10 s before seeing them.
  pollSeconds: POLL_SECONDS,
  log: (event) => {
    if (event.msg !== "worker ready") console.error(logLine(event));
  },
});
console.log(JSON.stringify({ ready: Object.keys(counted) }));

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      await worker?.stop();
      await prisma.$disconnect();
      await pool.end();
      // maxRSS is in kilobytes.
      const peakRssMb = Math.round(process.resourceUsage().maxRSS / 1024);
      process.stdout.write(`${JSON.stringify({ failures, messages, peakRssMb })}\n`, () =>
        process.exit(0),
      );
    })();
  });
}

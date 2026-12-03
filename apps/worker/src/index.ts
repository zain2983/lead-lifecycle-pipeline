// The local worker: `pnpm --filter @repo/worker start`. It consumes every queue that has a handler and is
// the only consumer of `triage`, because only this process can reach self-hosted Sim on the Mac.
// SIGINT or SIGTERM stops it gracefully; a second one, at least a second later, exits at once.
import { createSimClient } from "@repo/agent-runtime";
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPgPool, createPrismaClient } from "@repo/db";
import { createBoss } from "@repo/queue";
import { startAgentRunSync } from "./approvals.ts";
import { conversionHandlersFromEnv } from "./conversions.ts";
import { localWorkerHandlers } from "./handlers.ts";
import { hubspotUpsertHandlersFromEnv } from "./hubspot-upsert.ts";
import { captureJobErrors, startObservability } from "./observability.ts";
import { triageDepsFromEnv } from "./triage.ts";
import { startWorker, type Worker } from "./worker.ts";

const log = (event: Record<string, unknown>) =>
  console.info(logLine({ at: new Date().toISOString(), ...event }));

loadRootEnvFile();
const observability = startObservability("worker");
const env = loadEnv([
  "database",
  "databaseDirect",
  "hubspotTokenRefresh",
  "hubspotApi",
  "sim",
  "simTriage",
]);
// Prisma on DATABASE_URL (the transaction pooler when hosted); pg-boss on DIRECT_URL (the session
// pooler), because LISTEN needs it (docs/adr/0002-queue-and-db.md).
const pool = createPgPool(env.DATABASE_URL, { max: 3, applicationName: "worker:prisma" });
const prisma = createPrismaClient(pool);
const sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });
// About 0.4 s a round trip to the hosted database from the Mac, and about 1.6 s to open a connection.
const transaction = { timeout: 20_000, maxWait: 10_000 };
const deps = {
  ...triageDepsFromEnv(env, prisma),
  transaction,
  log,
  sim: {
    sim,
    workflowId: env.SIM_TRIAGE_WORKFLOW_ID,
    version: env.SIM_TRIAGE_WORKFLOW_VERSION,
    portalId: env.SIM_TRIAGE_PORTAL_ID,
  },
};

let worker: Worker | undefined;
let sync: ReturnType<typeof startAgentRunSync> | undefined;
let signalledAt: number | undefined;
async function shutdown(signal: string): Promise<void> {
  if (signalledAt !== undefined) {
    // pnpm may forward the same Ctrl-C the terminal already delivered.
    if (Date.now() - signalledAt < 1_000) return;
    log({ msg: "second signal: exiting without waiting", signal });
    process.exit(1);
  }
  signalledAt = Date.now();
  log({ msg: "stopping: waiting for running jobs", signal });
  try {
    await Promise.all([worker?.stop(), sync?.stop()]);
    await observability.shutdown();
    await prisma.$disconnect();
    await pool.end();
    log({ msg: "stopped", ms: Date.now() - signalledAt });
    process.exit(process.exitCode ?? 0);
  } catch (error) {
    log({ msg: "stop failed", error: errorText(error) });
    process.exit(1);
  }
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void shutdown(signal));

try {
  worker = await startWorker({
    makeBoss: () =>
      createBoss({
        mode: "worker",
        connectionString: env.DIRECT_URL,
        onError: (error) =>
          log({
            msg: "pg-boss error",
            error: errorText(error),
          }),
      }),
    handlers: captureJobErrors(
      localWorkerHandlers(deps, {
        ...conversionHandlersFromEnv({
          prisma,
          boss: () => {
            if (!worker) throw new Error("the worker is not started yet");
            return worker.boss();
          },
          transaction: deps.transaction,
          log,
        }),
        ...hubspotUpsertHandlersFromEnv({ prisma, transaction: deps.transaction, log }),
      }),
    ),
    log,
  });
  // Resumes approved or rejected proposals and follows runs to their end. A Sim that is down only logs.
  sync = startAgentRunSync({ prisma, sim, transaction, log });
} catch (error) {
  log({
    msg: "worker failed to start",
    error: errorText(error),
  });
  process.exit(1);
}

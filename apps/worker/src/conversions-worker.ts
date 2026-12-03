// The conversions-only worker: `pnpm --filter @repo/worker start:conversions`, and the worker of
// `docker compose --profile conversions` (PLAN Phase 10.7). It consumes the conversion queues and
// nothing that needs Sim.
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPgPool, createPrismaClient } from "@repo/db";
import { createBoss } from "@repo/queue";
import { conversionHandlersFromEnv } from "./conversions.ts";
import { captureJobErrors, startObservability } from "./observability.ts";
import { startWorker, type Worker } from "./worker.ts";

const log = (event: Record<string, unknown>) =>
  console.info(logLine({ at: new Date().toISOString(), ...event }));

loadRootEnvFile();
const observability = startObservability("conversions-worker");
// Fail at start-up, with the list of what is missing: this worker has nothing else to do.
const env = loadEnv(["database", "databaseDirect", "hubspotTokenRefresh", "hubspotApi"]);
const pool = createPgPool(env.DATABASE_URL, { max: 3, applicationName: "conversions:prisma" });
const prisma = createPrismaClient(pool);

let worker: Worker | undefined;
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log({ msg: "stopping: waiting for running jobs", signal });
  await worker?.stop();
  await observability.shutdown();
  await prisma.$disconnect();
  await pool.end();
  process.exit(process.exitCode ?? 0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void shutdown(signal));
}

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
    conversionHandlersFromEnv({
      prisma,
      boss: () => {
        if (!worker) throw new Error("the worker is not started yet");
        return worker.boss();
      },
      transaction: { timeout: 20_000, maxWait: 10_000 },
      log,
    }),
  ),
  log,
});

import { parseArgs } from "node:util";
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPgPool, createPrismaClient } from "@repo/db";
import {
  createBoss,
  ensureQueues,
  type PgBoss,
  type SweepSummary,
  startBossWithRetry,
  sweepOnce,
} from "@repo/queue";
import { conversionHandlersFromEnv } from "../conversions.ts";
import { sweeperHandlers } from "../handlers.ts";
import { hubspotUpsertHandlersFromEnv } from "../hubspot-upsert.ts";
import { captureJobErrors, Sentry } from "../observability.ts";

export const USAGE = `usage: pnpm ops sweep --once [--budget <seconds>]

  sweep --once   create or update the queues, pg-boss maintenance (expire abandoned jobs so they retry,
                 retention), release contacts held behind dead-lettered triage jobs, then work every queue
                 this process has a handler for except triage, within the budget (default 240 s), report
                 blocked contacts, write a Heartbeat row (source "sweeper") and stop. This is what
                 sweeper.yml runs.`;

/** A hold longer than one sweep interval is reported as a warning (docs/adr/0002-queue-and-db.md). */
export const BLOCKED_ALERT_SECONDS = 10 * 60;

/** GitHub Actions annotations for contacts held too long. IDs only. */
export function blockedWarnings(blocked: SweepSummary["blocked"]): string[] {
  return blocked
    .filter((b) => b.blockedSeconds === null || b.blockedSeconds > BLOCKED_ALERT_SECONDS)
    .map(
      (b) =>
        `::warning title=Blocked contact::${b.queue}: contact ${b.key} held by job ${b.jobId} for ${b.blockedSeconds ?? "?"} s. See pnpm ops queues.`,
    );
}

export interface SweepArgs {
  budgetSeconds: number;
}

/** Parse `sweep` arguments. Throws with the usage text on anything it doesn't understand. */
export function parseSweepArgs(argv: readonly string[]): SweepArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { once: { type: "boolean" }, budget: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 0) throw new Error(`unexpected argument ${positionals[0]}\n\n${USAGE}`);
  if (!values.once) throw new Error(`sweep only runs once per process: pass --once\n\n${USAGE}`);
  const budgetSeconds = values.budget === undefined ? 240 : Number(values.budget);
  if (!Number.isInteger(budgetSeconds) || budgetSeconds < 1 || budgetSeconds > 3_000) {
    throw new Error(`--budget must be a whole number of seconds from 1 to 3000\n\n${USAGE}`);
  }
  return { budgetSeconds };
}

/** Run one sweep. Returns false when it failed (the Heartbeat row records why). */
export async function runSweep({ budgetSeconds }: SweepArgs): Promise<boolean> {
  loadRootEnvFile();
  // pg-boss on the session pooler (DIRECT_URL), like migrations; Prisma on the transaction pooler.
  // See ADR 0002.
  const { DATABASE_URL, DIRECT_URL } = loadEnv(["database", "databaseDirect"]);
  const pool = createPgPool(DATABASE_URL, { max: 2, applicationName: "sweeper:prisma" });
  const prisma = createPrismaClient(pool);
  let boss: PgBoss | undefined;
  let summary: SweepSummary | undefined;
  let failure: string | undefined;
  try {
    boss = await startBossWithRetry(() =>
      createBoss({ mode: "sweeper", connectionString: DIRECT_URL }),
    );
    await ensureQueues(boss);
    const started = boss;
    const conversions = conversionHandlersFromEnv({
      prisma,
      boss: () => started,
      transaction: { timeout: 20_000, maxWait: 10_000 },
      log: (event) => console.log(logLine(event)),
    });
    const upsert = hubspotUpsertHandlersFromEnv({
      prisma,
      transaction: { timeout: 20_000, maxWait: 10_000 },
      log: (event) => console.log(logLine(event)),
    });
    summary = await sweepOnce(
      boss,
      captureJobErrors(sweeperHandlers({ ...conversions, ...upsert })),
      {
        budgetSeconds,
      },
    );
  } catch (error) {
    Sentry.captureException(error);
    failure = errorText(error);
  }
  const detail = failure ? { ok: false, error: failure } : { ok: true, ...summary };
  // Rate-limit counters live a day (docs/adr/0012-rate-limits.md). A failure here doesn't fail the sweep.
  await prisma.rateLimitWindow
    .deleteMany({ where: { windowStart: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } })
    .catch(() => console.log(logLine({ msg: "rate limit retention failed" })));
  try {
    const heartbeat = await prisma.heartbeat.create({
      data: { source: "sweeper", detail: JSON.stringify(detail) },
    });
    console.log(logLine({ sweep: detail, heartbeatId: heartbeat.id.toString() }));
    if (process.env.GITHUB_ACTIONS) {
      for (const line of blockedWarnings(summary?.blocked ?? [])) console.log(line);
    }
  } catch (error) {
    failure ??= `heartbeat: ${errorText(error)}`;
    console.log(logLine({ sweep: detail, heartbeatError: failure }));
  } finally {
    // stop() waits (up to 10 s) for a batch still running when the budget ran out.
    await boss
      ?.stop({ timeout: 10_000 })
      .catch((error: unknown) => console.error(errorText(error)));
    await prisma.$disconnect();
    await pool.end();
  }
  return failure === undefined;
}

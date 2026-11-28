import type { PgBoss } from "pg-boss";
import { findBlockedKeys, releaseDeadLettered, type SchemaOption } from "./dead-letter.ts";
import { drainQueues, type QueueHandlers } from "./drain.ts";
import { APP_QUEUES, type AppQueueDefinition, TRIAGE_QUEUE } from "./queues.ts";

export interface SweepSummary {
  /** Time spent in pg-boss maintenance (expiry, retention) before any work. */
  supervisedMs: number;
  /** Contacts released on a `release` queue after a dead-lettered job. */
  released: { queue: string; key: string; jobId: string }[];
  /** Contacts still waiting behind a failed job after this pass, and for how long. */
  blocked: { queue: string; key: string; jobId: string; blockedSeconds: number | null }[];
  worked: string[];
  skipped: { name: string; reason: string }[];
  processed: number;
  failed: number;
  timedOut: boolean;
  durationMs: number;
}

/**
 * One sweeper pass on a started `sweeper`-mode instance:
 *
 * 1. `supervise()`: pg-boss maintenance. Jobs a killed process left `active` past their expiry go to
 *    `retry` (or `failed` and the dead-letter queue when out of retries), and retention runs. pg-boss
 *    rate-limits each step per queue across instances (`monitorIntervalSeconds`, default 60 s), so a
 *    queue another instance monitored less than a minute ago is skipped until its next pass.
 * 2. `releaseDeadLettered()`: on `release` queues, let a contact's next job run after a dead-letter.
 * 3. Work every queue this process has a handler for, except `triage`, until nothing is ready or the
 *    budget (counted from the start of the pass) runs out. Dead-letter queues are never worked.
 * 4. Report the keys still blocked (`getBlockedKeys()`), for the caller to alert on.
 */
export async function sweepOnce(
  boss: PgBoss,
  handlers: QueueHandlers,
  options: SchemaOption & { budgetSeconds: number; queues?: readonly AppQueueDefinition[] },
): Promise<SweepSummary> {
  const { budgetSeconds, queues = APP_QUEUES } = options;
  if (Object.hasOwn(handlers, TRIAGE_QUEUE)) {
    throw new Error(
      "sweepOnce: triage runs only on the local worker, the one process that reaches Sim",
    );
  }
  const started = Date.now();
  await boss.supervise();
  const supervisedMs = Date.now() - started;
  const { released } = await releaseDeadLettered(boss, queues, options);
  const deadLetterQueues = new Set(queues.map((queue) => queue.options.deadLetter));

  const toWork: Record<string, QueueHandlers[string]> = {};
  const skipped: SweepSummary["skipped"] = [];
  for (const { name } of await boss.getQueues()) {
    const handler = handlers[name];
    if (name === TRIAGE_QUEUE) skipped.push({ name, reason: "triage: local worker only" });
    else if (deadLetterQueues.has(name)) {
      skipped.push({ name, reason: "dead-letter queue: pnpm ops replay" });
    } else if (handler) toWork[name] = handler;
    else skipped.push({ name, reason: "no handler in this process" });
  }

  const remainingSeconds = Math.max(1, budgetSeconds - (Date.now() - started) / 1000);
  const drained = await drainQueues(boss, toWork, { timeoutSeconds: remainingSeconds });
  const blocked = (await findBlockedKeys(boss, queues)).map(({ queue, key, jobId, failedAt }) => ({
    queue,
    key,
    jobId,
    blockedSeconds: failedAt
      ? Math.max(0, Math.round((Date.now() - failedAt.getTime()) / 1000))
      : null,
  }));
  return {
    supervisedMs,
    released: released.map(({ queue, key, jobId }) => ({ queue, key, jobId })),
    blocked,
    worked: drained.queues,
    skipped,
    processed: drained.processed,
    failed: drained.failed,
    timedOut: drained.timedOut,
    durationMs: Date.now() - started,
  };
}

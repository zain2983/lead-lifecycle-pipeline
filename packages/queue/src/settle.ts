import { type ErrorClass, errorText } from "@repo/core";
import type { JobResult, PgBoss, WorkOptions } from "pg-boss";
import type { JobHandler } from "./drain.ts";

/**
 * A failure no retry can fix (PLAN Phase 11.2): the job goes straight to its dead-letter queue, where
 * `pnpm ops replay` puts it back once the cause is fixed. On a `hold` queue its contact waits, as after
 * the last retry.
 */
export class PermanentJobError extends Error {
  override name = "PermanentJobError";
  constructor(
    message: string,
    readonly errorClass: ErrorClass,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** What a failed attempt leaves in the job's output: the name, the message and our error class. */
export function failureOutput(error: unknown) {
  const { name, message, errorClass } = (error ?? {}) as {
    name?: string;
    message?: string;
    errorClass?: string;
  };
  return {
    name: name ?? "Error",
    // Stored with the job, copied to its dead-letter queue and shown on the console.
    message: errorText(error instanceof Error ? error : (message ?? String(error))),
    ...(errorClass ? { errorClass } : {}),
  };
}

/** The wait a failed call was asked for (`Retry-After`), from the error or the one that caused it. */
function askedToWait(error: unknown): number {
  const found = (error ?? {}) as { retryAfterMs?: unknown; cause?: { retryAfterMs?: unknown } };
  const wait = found.retryAfterMs ?? found.cause?.retryAfterMs;
  return typeof wait === "number" && wait > 0 ? wait : 0;
}

/**
 * Fail a job and make its next attempt no sooner than `wait` from now. pg-boss takes no delay with a failure,
 * so the job is failed here (the settlement that follows only touches `active` jobs) and its retry moved later
 * where the queue's own backoff would come first. A job with no retry left is dead-lettered as usual. If this
 * process dies between the two steps, the retry runs on the queue's backoff.
 */
async function failNoSoonerThan(
  boss: PgBoss,
  name: string,
  id: string,
  output: ReturnType<typeof failureOutput>,
  wait: number,
): Promise<void> {
  const notBefore = new Date(Date.now() + wait);
  await boss.fail(name, id, output);
  const [job] = await boss.findJobs(name, { id });
  if (job?.state === "retry" && job.startAfter < notBefore) {
    await boss.update(name, undefined, { id, startAfter: notBefore });
  }
}

/**
 * `boss.work` for one of our handlers, one job at a time. Settled per job (pg-boss's `perJobResults`), so
 * a `PermanentJobError` can skip the remaining retries. Every process that consumes a queue registers
 * through here.
 */
export function workQueue(
  boss: PgBoss,
  name: string,
  handler: JobHandler,
  options: WorkOptions = {},
  onFetch?: () => void,
): Promise<string> {
  return boss.work<unknown>(
    name,
    { ...options, batchSize: 1, perJobResults: true as const },
    async (jobs) => {
      onFetch?.();
      const results: JobResult[] = [];
      for (const job of jobs) {
        try {
          const output = await handler(job);
          results.push({ id: job.id, status: "completed", output });
        } catch (error) {
          const output = failureOutput(error);
          const permanent = error instanceof PermanentJobError;
          const wait = permanent ? 0 : askedToWait(error);
          if (wait > 0) {
            await failNoSoonerThan(boss, name, job.id, output, wait);
            // Already settled: this result matches no active job.
            results.push({ id: job.id, status: "completed", output });
          } else {
            results.push({ id: job.id, status: permanent ? "deadletter" : "failed", output });
          }
        }
      }
      return results;
    },
  );
}

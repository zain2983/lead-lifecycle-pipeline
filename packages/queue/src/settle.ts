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
          results.push({
            id: job.id,
            status: error instanceof PermanentJobError ? "deadletter" : "failed",
            output: failureOutput(error),
          });
        }
      }
      return results;
    },
  );
}

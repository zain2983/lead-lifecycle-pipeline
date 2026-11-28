import { randomUUID } from "node:crypto";
import { loadEnv } from "@repo/core";
import type { Job, PgBoss } from "pg-boss";
import { drainQueues } from "../src/drain.ts";

export function databaseUrl(): string {
  return loadEnv(["database"]).DATABASE_URL;
}

/** A queue name no other test (or run) uses, so tests never see each other's jobs or monitor claims. */
export function uniqueQueue(prefix: string): string {
  return `test-${prefix}-${randomUUID().slice(0, 8)}`;
}

/** Heartbeat.source for rows tests write, so cleanup can't touch anything else. */
export const TEST_SOURCE = "test:queue";

/**
 * Drain until nothing is ready, however many passes the retries take. Returns the job ids in the order
 * their attempts ran.
 */
export async function drainAll(
  boss: PgBoss,
  queue: string,
  handle: (job: Job<unknown>) => unknown,
): Promise<string[]> {
  const attempts: string[] = [];
  for (;;) {
    const { processed } = await drainQueues(
      boss,
      {
        [queue]: async (job) => {
          attempts.push(job.id);
          return handle(job);
        },
      },
      { timeoutSeconds: 20 },
    );
    if (processed === 0) return attempts;
  }
}

/** A handler that fails every job whose data says `poison`. */
export function failPoison(job: Job<unknown>): unknown {
  if ((job.data as { poison?: boolean }).poison) throw new Error("poison message");
  return { ok: true };
}

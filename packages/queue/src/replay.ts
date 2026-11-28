import type { JobWithMetadata, PgBoss } from "pg-boss";
import {
  findBlockedKeys,
  inBossTransaction,
  lockJob,
  pgBossSchema,
  type SchemaOption,
} from "./dead-letter.ts";
import { APP_QUEUES, type AppQueueDefinition } from "./queues.ts";

/**
 * Put dead-lettered and failed jobs back on their queue (`pnpm ops replay`). What pg-boss 12 allows, and
 * so what each item does:
 *
 * - **`retry_in_place`**: the failed original is still on the queue (`hold` queues, or a `release` queue
 *   before the release pass ran). `retry()` moves that same row back: same id, same `created_on`, same
 *   payload and key, so it stays ahead of the jobs waiting behind it. It gets **one more attempt**
 *   (`retry_limit` + 1); if that fails it is dead-lettered again.
 * - **`resend`**: the original is gone (released). It is sent again under the **original job id** with the
 *   same payload (which carries the event's own timestamps) and key, with a full set of retries.
 *   **`created_on` can't be kept**: `send()` has no option for it, so the job joins the back of its
 *   contact's queue. The original creation time stays visible on the dead-letter copy until it is replayed,
 *   and in this command's output.
 *
 * Either way the dead-letter copy is deleted in the same transaction, so a second replay finds nothing.
 * pg-boss's own `redrive()` is not used: it gives the job a new id and creation time, and on a `hold`
 * queue leaves it waiting behind the failed original.
 */
export type ReplayAction = "retry_in_place" | "resend" | "skip";

export interface ReplayItem {
  queue: string;
  /** The original job's id. */
  jobId: string;
  key: string | null;
  action: ReplayAction;
  /** Why it is skipped. */
  reason?: string;
  originalCreatedOn: Date;
  /** When it was dead-lettered (or failed, if it has no dead-letter copy). */
  failedAt: Date;
  deadLetterJobId?: string;
}

export interface ReplayOptions extends SchemaOption {
  /** Only jobs dead-lettered (or failed) at or after this time. */
  since: Date;
  queues?: readonly AppQueueDefinition[];
}

function definitionOf(queue: string, queues: readonly AppQueueDefinition[]): AppQueueDefinition {
  const found = queues.find((definition) => definition.name === queue);
  if (!found) {
    throw new Error(
      `replay: unknown queue "${queue}". Queues: ${queues.map((q) => q.name).join(", ")}`,
    );
  }
  return found;
}

/** pg-boss's largest page. */
const PAGE = 100_000;

/** What a replay would do, oldest original first. Read-only. */
export async function planReplay(
  boss: PgBoss,
  queue: string,
  options: ReplayOptions,
): Promise<ReplayItem[]> {
  const definition = definitionOf(queue, options.queues ?? APP_QUEUES);
  const { since } = options;
  const items: ReplayItem[] = [];
  const covered = new Set<string>();

  const dead = await boss.findJobs(definition.options.deadLetter, { limit: PAGE });
  // Newest copy first: if one job was dead-lettered twice, the latest copy is the one replayed.
  for (const copy of [...dead].reverse()) {
    const { sourceId, sourceName, sourceCreatedOn } = copy;
    if (sourceName !== queue || !sourceId) continue;
    const seen = covered.has(sourceId);
    covered.add(sourceId);
    if (copy.createdOn < since) continue;
    const item: ReplayItem = {
      queue,
      jobId: sourceId,
      key: copy.singletonKey,
      originalCreatedOn: sourceCreatedOn ?? copy.createdOn,
      failedAt: copy.createdOn,
      deadLetterJobId: copy.id,
      action: "resend",
    };
    const [original] = await boss.findJobs(queue, { id: sourceId });
    if (seen) {
      items.push({ ...item, action: "skip", reason: "an older copy of a job listed here" });
    } else if (copy.state !== "created") {
      items.push({ ...item, action: "skip", reason: `dead-letter copy is ${copy.state}` });
    } else if (!original) {
      items.push(item);
    } else if (original.state === "failed") {
      items.push({ ...item, action: "retry_in_place" });
    } else {
      items.push({ ...item, action: "skip", reason: `the original is ${original.state}` });
    }
  }

  // Failed jobs with no dead-letter copy (deleted or expired there).
  for (const blocked of await findBlockedKeys(boss, [definition])) {
    if (covered.has(blocked.jobId)) continue;
    const [job] = await boss.findJobs(queue, { id: blocked.jobId });
    if (!job || (job.completedOn ?? job.createdOn) < since) continue;
    items.push(failedItem(queue, job));
  }

  return items.sort((a, b) => a.originalCreatedOn.getTime() - b.originalCreatedOn.getTime());
}

function failedItem(queue: string, job: JobWithMetadata<unknown>): ReplayItem {
  return {
    queue,
    jobId: job.id,
    key: job.singletonKey,
    action: "retry_in_place",
    originalCreatedOn: job.createdOn,
    failedAt: job.completedOn ?? job.createdOn,
  };
}

/**
 * Replay what `planReplay` lists, one transaction per job, in the original order. An item that changed
 * since it was planned comes back as `skip` with the reason; nothing is sent twice.
 */
export async function replayDeadLettered(
  boss: PgBoss,
  queue: string,
  options: ReplayOptions,
): Promise<ReplayItem[]> {
  const schema = pgBossSchema(options);
  const definition = definitionOf(queue, options.queues ?? APP_QUEUES);
  const deadLetter = definition.options.deadLetter;
  const results: ReplayItem[] = [];
  for (const item of await planReplay(boss, queue, options)) {
    if (item.action === "skip") {
      results.push(item);
      continue;
    }
    const skipped = await inBossTransaction(boss, async (db): Promise<string | undefined> => {
      const copyId = item.deadLetterJobId;
      if (copyId && !(await lockJob(db, schema, deadLetter, copyId, "created"))) {
        return "the dead-letter copy is gone (replayed by someone else?)";
      }
      if (item.action === "retry_in_place") {
        if (!(await lockJob(db, schema, queue, item.jobId, "failed"))) {
          return "the original is no longer failed";
        }
        await boss.retry(queue, item.jobId, { db });
      } else {
        const [copy] = await boss.findJobs<object>(deadLetter, { id: copyId, db });
        if (!copy) return "the dead-letter copy is gone";
        const sent = await boss.send(queue, copy.data, {
          id: item.jobId,
          ...(item.key === null ? {} : { singletonKey: item.key }),
          db,
        });
        if (sent === null) return "a job with the original id is already on the queue";
      }
      if (copyId) await boss.deleteJob(deadLetter, copyId, { db });
      return undefined;
    });
    results.push(skipped ? { ...item, action: "skip", reason: skipped } : item);
  }
  return results;
}

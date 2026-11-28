import type { Db, JobWithMetadata, PgBoss } from "pg-boss";
import { APP_QUEUES, type AppQueueDefinition } from "./queues.ts";

/** A contact whose later jobs wait behind a failed job (`key_strict_fifo`). */
export interface BlockedKey {
  queue: string;
  key: string;
  /** The failed job holding the key. */
  jobId: string;
  failedAt: Date | null;
  onDeadLetter: AppQueueDefinition["onDeadLetter"];
}

export interface SchemaOption {
  /** pg-boss's schema. Tests use their own; everything else uses the default. */
  schema?: string;
}

export function pgBossSchema({ schema = "pgboss" }: SchemaOption = {}): string {
  // It goes into SQL text.
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new TypeError(`not a schema name: ${schema}`);
  return schema;
}

/**
 * Run `work` in one transaction on pg-boss's own pool (worker, sweeper and CLI instances; a `vercel`
 * instance on a caller-owned pool can't). Pass the `db` it receives to every pg-boss call inside.
 */
export async function inBossTransaction<T>(boss: PgBoss, work: (db: Db) => Promise<T>): Promise<T> {
  const db = boss.getDb();
  if (!db.beginTransaction) {
    throw new Error("inBossTransaction: this pg-boss instance can't open transactions");
  }
  const transaction = await db.beginTransaction();
  try {
    const result = await work(transaction.db);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

/** Lock one job row if it is still in `state`, so nobody else moves it until the transaction ends. */
export async function lockJob(
  db: Db,
  schema: string,
  queue: string,
  id: string,
  state: JobWithMetadata["state"],
): Promise<boolean> {
  const { rows } = await db.executeSql(
    `SELECT 1 FROM ${schema}.job WHERE name = $1 AND id = $2::uuid AND state = '${state}' FOR UPDATE`,
    [queue, id],
  );
  return rows.length > 0;
}

/** Every blocked contact on the app queues, with the failed job holding it. Missing queues are skipped. */
export async function findBlockedKeys(
  boss: PgBoss,
  queues: readonly AppQueueDefinition[] = APP_QUEUES,
): Promise<BlockedKey[]> {
  const existing = new Set(
    (await boss.getQueues(queues.map((queue) => queue.name)))
      .filter((queue) => queue.policy === "key_strict_fifo")
      .map((queue) => queue.name),
  );
  const blocked: BlockedKey[] = [];
  for (const { name, onDeadLetter } of queues) {
    if (!existing.has(name)) continue;
    for (const key of await boss.getBlockedKeys(name)) {
      const failed = (await boss.findJobs(name, { key })).find((job) => job.state === "failed");
      // Retried or deleted since getBlockedKeys answered.
      if (!failed) continue;
      blocked.push({
        queue: name,
        key,
        jobId: failed.id,
        failedAt: failed.completedOn,
        onDeadLetter,
      });
    }
  }
  return blocked;
}

export interface ReleaseResult {
  released: BlockedKey[];
  /** Left blocked on a `release` queue because no dead-letter copy holds the payload any more. */
  kept: BlockedKey[];
}

/**
 * The `release` half of docs/adr/0002 (today: `triage`): delete each failed original whose payload is in
 * the dead-letter queue, so the contact's next job runs. A failed job with no dead-letter copy is never
 * deleted, because that would lose it. `hold` queues are never touched. The local worker runs this every
 * few seconds, and the sweeper after its maintenance pass.
 */
export async function releaseDeadLettered(
  boss: PgBoss,
  queues: readonly AppQueueDefinition[] = APP_QUEUES,
  options: SchemaOption = {},
): Promise<ReleaseResult> {
  const schema = pgBossSchema(options);
  const releasing = queues.filter((queue) => queue.onDeadLetter === "release");
  const result: ReleaseResult = { released: [], kept: [] };
  for (const blocked of await findBlockedKeys(boss, releasing)) {
    const deadLetter = releasing.find((queue) => queue.name === blocked.queue)?.options.deadLetter;
    if (!deadLetter) continue;
    const copy = (await boss.findJobs(deadLetter, { key: blocked.key })).find(
      (job) => job.sourceId === blocked.jobId,
    );
    if (!copy) {
      result.kept.push(blocked);
      continue;
    }
    const deleted = await inBossTransaction(boss, async (db) => {
      // Still failed? `ops replay` may have retried it since it was read.
      if (!(await lockJob(db, schema, blocked.queue, blocked.jobId, "failed"))) return false;
      await boss.deleteJob(blocked.queue, blocked.jobId, { db });
      return true;
    });
    if (deleted) result.released.push(blocked);
  }
  return result;
}

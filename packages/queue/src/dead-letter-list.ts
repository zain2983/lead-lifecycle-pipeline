import { pgBossSchema, type SchemaOption } from "./dead-letter.ts";
import { APP_QUEUES, type AppQueueDefinition } from "./queues.ts";

/**
 * The dead-letter queues' jobs for the console, newest first. One SELECT: it starts no pg-boss instance,
 * creates nothing and changes nothing. Only IDs leave: the job's payload is read key by key, so a payload
 * that one day holds personal data doesn't reach a page by default.
 */
export interface DeadLetterRow {
  queue: string;
  /** The original job's ID: what `ops replay` puts back. */
  jobId: string | null;
  key: string | null;
  /** The original is still on its queue as `failed`, holding its key. */
  blocking: boolean;
  deadLetteredAt: Date;
  originalCreatedAt: Date | null;
  retries: number | null;
  errorName: string | null;
  errorMessage: string | null;
  errorClass: string | null;
  kind: string | null;
  conversionEventId: string | null;
  crmEventId: string | null;
}

export interface SqlRunner {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export async function listDeadLettered(
  db: SqlRunner,
  options: SchemaOption & { queues?: readonly AppQueueDefinition[]; limit?: number } = {},
): Promise<DeadLetterRow[]> {
  const schema = pgBossSchema(options);
  const queues = options.queues ?? APP_QUEUES;
  const { rows } = await db.executeSql(
    `SELECT d.source_name AS queue, d.source_id::text AS "jobId", d.singleton_key AS key,
            EXISTS (SELECT 1 FROM ${schema}.job o
                     WHERE o.name = d.source_name AND o.id = d.source_id AND o.state = 'failed') AS blocking,
            d.created_on AS "deadLetteredAt", d.source_created_on AS "originalCreatedAt",
            d.source_retry_count AS retries,
            d.source_output->>'name' AS "errorName",
            left(d.source_output->>'message', 300) AS "errorMessage",
            d.source_output->>'errorClass' AS "errorClass",
            d.data->>'kind' AS kind,
            d.data->>'conversionEventId' AS "conversionEventId",
            d.data->>'crmEventId' AS "crmEventId"
       FROM ${schema}.job d
      WHERE d.name = ANY($1::text[])
      ORDER BY d.created_on DESC
      LIMIT $2`,
    [queues.map((queue) => queue.options.deadLetter), options.limit ?? 200],
  );
  return rows as DeadLetterRow[];
}

import type { PrismaClient } from "@repo/db";
import { APP_QUEUES } from "@repo/queue";

/** Every number of a load run that comes from the database. Read-only. */
const QUEUE_NAMES = APP_QUEUES.map((q) => q.name);

type Rows<T> = Promise<T[]>;

export interface JobStats {
  queue: string;
  kind: string;
  state: string;
  jobs: number;
  retried: number;
  retries: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

/** pg-boss keeps each job's last start and completion: the percentiles are of that last attempt. */
export function jobStats(prisma: PrismaClient): Rows<JobStats> {
  return prisma.$queryRaw<JobStats[]>`
    SELECT name AS queue, coalesce(data->>'kind', '') AS kind, state::text AS state,
           count(*)::int AS jobs,
           count(*) FILTER (WHERE retry_count > 0)::int AS retried,
           coalesce(sum(retry_count), 0)::int AS retries,
           round(percentile_cont(0.5) WITHIN GROUP (
             ORDER BY extract(epoch FROM completed_on - started_on) * 1000)::numeric, 1)::float8 AS "p50Ms",
           round(percentile_cont(0.95) WITHIN GROUP (
             ORDER BY extract(epoch FROM completed_on - started_on) * 1000)::numeric, 1)::float8 AS "p95Ms"
      FROM pgboss.job
     WHERE name = ANY(${QUEUE_NAMES})
     GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`;
}

/** Seconds, between two instants, in which at least one job finished. Idle waits don't count. */
export async function busySeconds(prisma: PrismaClient, from: Date, to: Date): Promise<number> {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(DISTINCT date_trunc('second', completed_on))::int AS n FROM pgboss.job
     WHERE name = ANY(${QUEUE_NAMES}) AND completed_on >= ${from} AND completed_on < ${to}`;
  return row?.n ?? 0;
}

/** The rate over each full minute, to show whether it changes as the backlog shrinks. */
export const perMinute = (prisma: PrismaClient) =>
  prisma.$queryRaw<{ minute: string; queue: string; jobs: number }[]>`
    SELECT to_char(date_trunc('minute', completed_on) AT TIME ZONE 'UTC', 'HH24:MI') AS minute,
           name AS queue, count(*)::int AS jobs
      FROM pgboss.job WHERE name = ANY(${QUEUE_NAMES}) AND completed_on IS NOT NULL
     GROUP BY 1, 2 ORDER BY 1, 2`;

export interface DeadLetterGroup {
  queue: string;
  errorClass: string;
  message: string;
  jobs: number;
}

export function deadLetters(prisma: PrismaClient): Rows<DeadLetterGroup> {
  return prisma.$queryRaw<DeadLetterGroup[]>`
    SELECT name AS queue,
           coalesce(coalesce(source_output, output)->>'errorClass',
                    coalesce(source_output, output)->>'name', 'unrecorded') AS "errorClass",
           regexp_replace(left(coalesce(coalesce(source_output, output)->>'message', ''), 140),
                          '[0-9]+', 'N', 'g') AS message,
           count(*)::int AS jobs
      FROM pgboss.job WHERE name LIKE '%-dlq'
     GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC`;
}

/** Jobs that can't run because an earlier job of their key failed (a `hold` queue). */
export async function heldJobs(prisma: PrismaClient): Promise<{ queue: string; jobs: number }[]> {
  return prisma.$queryRaw`
    SELECT j.name AS queue, count(*)::int AS jobs FROM pgboss.job j
     WHERE j.state < 'active'
       AND EXISTS (SELECT 1 FROM pgboss.job f
                    WHERE f.name = j.name AND f.singleton_key = j.singleton_key AND f.state = 'failed')
     GROUP BY 1 ORDER BY 1`;
}

export const deliveryStates = (prisma: PrismaClient) =>
  prisma.$queryRaw<{ destination: string; state: string; reason: string; rows: number }[]>`
    SELECT destination::text AS destination, state::text AS state,
           regexp_replace(split_part(coalesce(reason, ''), ',', 1), '[0-9]+', 'N', 'g') AS reason,
           count(*)::int AS rows
      FROM delivery_status GROUP BY 1, 2, 3 ORDER BY 1, 2, 4 DESC`;

export const attemptsByClass = (prisma: PrismaClient) =>
  prisma.$queryRaw<
    {
      destination: string;
      mode: string;
      status: string;
      errorClass: string;
      httpStatus: number | null;
      attempts: number;
    }[]
  >`
    SELECT destination::text AS destination, mode::text AS mode, status::text AS status,
           coalesce(error_class, '') AS "errorClass", http_status AS "httpStatus",
           count(*)::int AS attempts
      FROM delivery_attempt GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5`;

/** The ledger against what the mock platforms took: no row may claim more than they hold. */
export async function ledgerTotals(prisma: PrismaClient) {
  const [row] = await prisma.$queryRaw<
    { metaAccepted: number; googleRequested: number; sentTwice: number }[]
  >`
    SELECT
      (SELECT count(*)::int FROM delivery_status
        WHERE destination = 'meta' AND state = 'accepted') AS "metaAccepted",
      (SELECT count(DISTINCT conversion_event_id)::int FROM delivery_attempt
        WHERE destination = 'google' AND platform_request_id IS NOT NULL) AS "googleRequested",
      (SELECT count(*)::int FROM (
        SELECT conversion_event_id, destination FROM delivery_attempt
         WHERE status = 'accepted' AND mode <> 'validate_only'
         GROUP BY 1, 2 HAVING count(*) > 1) twice) AS "sentTwice"`;
  return row as NonNullable<typeof row>;
}

export interface TableSize {
  table: string;
  rows: number;
  totalBytes: number;
  indexBytes: number;
}

export interface Sizes {
  databaseBytes: number;
  tables: TableSize[];
}

/** Sizes with indexes and TOAST; a partitioned table is summed with its partitions. */
export async function sizes(prisma: PrismaClient): Promise<Sizes> {
  const [database] = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT pg_database_size(current_database()) AS bytes`;
  const found = await prisma.$queryRaw<
    { table: string; parts: string[]; total: bigint; indexes: bigint }[]
  >`
    SELECT n.nspname || '.' || coalesce(p.relname, c.relname) AS "table",
           array_agg(format('%I.%I', n.nspname, c.relname)) AS parts,
           sum(pg_total_relation_size(c.oid))::bigint AS total,
           sum(pg_indexes_size(c.oid))::bigint AS indexes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_inherits i ON i.inhrelid = c.oid
      LEFT JOIN pg_class p ON p.oid = i.inhparent
     WHERE c.relkind = 'r' AND n.nspname IN ('public', 'pgboss')
     GROUP BY 1 ORDER BY 3 DESC`;
  const tables: TableSize[] = [];
  for (const { table, parts, total, indexes } of found) {
    let rows = 0;
    // The names come from the catalogue, quoted by format('%I').
    for (const part of parts) {
      const [count] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM ${part}`,
      );
      rows += Number(count?.n ?? 0);
    }
    tables.push({ table, rows, totalBytes: Number(total), indexBytes: Number(indexes) });
  }
  return { databaseBytes: Number(database?.bytes ?? 0), tables };
}

export interface Backlog {
  active: number;
  /** Due now and not behind a failed job. */
  ready: number;
  /** Due later (polls, waits). */
  deferred: number;
  completed: number;
}

export async function backlog(prisma: PrismaClient): Promise<Backlog> {
  const [row] = await prisma.$queryRaw<Backlog[]>`
    SELECT count(*) FILTER (WHERE j.state = 'active')::int AS active,
           count(*) FILTER (WHERE j.state < 'active' AND j.start_after <= now()
             AND NOT EXISTS (SELECT 1 FROM pgboss.job f
               WHERE f.name = j.name AND f.singleton_key = j.singleton_key AND f.state = 'failed'))::int AS ready,
           count(*) FILTER (WHERE j.state < 'active' AND j.start_after > now())::int AS deferred,
           (SELECT count(*)::int FROM pgboss.job
             WHERE name = ANY(${QUEUE_NAMES}) AND state > 'active') AS completed
      FROM pgboss.job j
     WHERE j.name = ANY(${QUEUE_NAMES}) AND j.state <= 'active'`;
  return row as Backlog;
}

/**
 * Time compression, the one thing a load run does that production doesn't: make waiting jobs due now.
 * `retry` skips a failed attempt's backoff; `created` skips a follow-up's delay (a Google status poll).
 */
export function release(prisma: PrismaClient, state: "retry" | "created"): Promise<number> {
  return prisma.$executeRaw`
    UPDATE pgboss.job SET start_after = now()
     WHERE name = ANY(${QUEUE_NAMES}) AND state = ${state}::pgboss.job_state AND start_after > now()`;
}

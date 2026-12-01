import { parseArgs } from "node:util";
import { purgeTicketPii } from "@repo/agent-runtime/store";
import { errorText, loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient, Prisma, type PrismaClient } from "@repo/db";
import { APP_QUEUES } from "@repo/queue";
import { erase, samePerson } from "./erase.ts";

/**
 * How long each kind of row is kept, in days. Chosen for a demo; a real business sets them with whoever
 * answers for its privacy notice. They keep the free database under 250 MB (PLAN Phase 14.1;
 * docs/evidence/phase-14/load.md has the sizes).
 *
 * Not touched: the delivery ledger and lead consent records (append-only), conversions and CRM events
 * (reconciliation counts them), failed and dead-lettered jobs (pg-boss keeps them 90 days: deleting a
 * failed job would release its contact), and `rate_limit_window` (the limiter and the sweeper delete it).
 */
export const RETENTION_DAYS = {
  /** "A runtime was alive" rows. The newest of each source stays. */
  heartbeats: 30,
  /** Stored reconciliation runs and their rows. */
  reconciliationRuns: 180,
  /** Visits with no click ID that never became a lead. They fill the 30-day reconciliation and no more. */
  visitsWithoutLead: 30,
  /** Visits with a click ID and no lead yet: the capture cookie and Google's click window are 90 days. */
  clickedVisitsWithoutLead: 90,
  /**
   * Completed and cancelled queue jobs. The reconciliation explains skipped changes with them, so this must
   * stay above its range (30 days by default): an older range reports those changes as unexplained.
   */
  finishedJobs: 40,
  /**
   * A person's data, once all their leads are older than this: past Google's 90-day click window and a year
   * of reporting.
   */
  leadPersonalData: 400,
  /** What this database quotes of a helpdesk ticket (agent output, approval text), from its intake. */
  ticketPersonalData: 400,
} as const;

/**
 * The most visits without a lead that are kept, whatever their age: `/api/collect` is public, and its rate
 * limit is per address. Visits seen in the last day are never deleted for the cap, so a flood can exceed it
 * for a day. A visit and its banner row take about 0.7 kB, so this is about 35 MB.
 */
export const MAX_VISITS_WITHOUT_LEAD = 50_000;

export const RETENTION_USAGE = `usage: pnpm ops retention [--apply]

  retention      delete heartbeats older than ${RETENTION_DAYS.heartbeats} days, reconciliation runs older than ${RETENTION_DAYS.reconciliationRuns}, visits
                 without a lead older than ${RETENTION_DAYS.visitsWithoutLead} (with a click ID: ${RETENTION_DAYS.clickedVisitsWithoutLead}) or past the newest ${MAX_VISITS_WITHOUT_LEAD},
                 the banner consent rows of deleted visits, and finished queue jobs older than ${RETENTION_DAYS.finishedJobs};
                 erase the personal data of leads older than ${RETENTION_DAYS.leadPersonalData} and of tickets older than
                 ${RETENTION_DAYS.ticketPersonalData} (at most 500 of each a run). Without --apply it only counts them. Prints the
                 database's size.`;

export function parseRetentionArgs(argv: readonly string[]): { apply: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: { apply: { type: "boolean" } },
    strict: true,
  });
  return { apply: values.apply ?? false };
}

export const LEADS_PER_RUN = 500;
export const TICKETS_PER_RUN = 500;

export interface RetentionResult {
  applied: boolean;
  heartbeats: number;
  reconciliationRuns: number;
  /** Deleted for their age. */
  visitsWithoutLead: number;
  /** Deleted to keep the cap. */
  visitsOverCap: number;
  /** Banner rows of visits that are gone. */
  consentOfDeletedVisits: number;
  finishedJobs: number;
  leadPersonalData: number;
  ticketPersonalData: number;
  /** The whole database now, after any deletes (Postgres reuses the space; the number rarely drops). */
  databaseMegabytes: number;
}

export interface RetentionOptions {
  apply: boolean;
  now?: Date;
  maxVisitsWithoutLead?: number;
  pgBossSchema?: string;
}

const count = (rows: { n: bigint }[]) => Number(rows[0]?.n ?? 0);

/**
 * Visits without a lead that are due, and the banner rows that go with them. `lead.session_id` is
 * deliberately not a foreign key, so the "no lead" test is a join written out.
 */
async function visitRetention(
  prisma: PrismaClient,
  options: { apply: boolean; now: Date; cap: number },
) {
  const { apply, now, cap } = options;
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const plain = before(RETENTION_DAYS.visitsWithoutLead);
  const clicked = before(RETENTION_DAYS.clickedVisitsWithoutLead);
  const dayAgo = before(1);
  const due = Prisma.sql`
    WITH idle AS (
      SELECT s.id, s.last_seen_at,
             coalesce(s.gclid, s.gbraid, s.wbraid, s.fbclid, s.fbc, s.msclkid, s.ttclid) IS NOT NULL
               AS clicked
        FROM attribution_session s
       WHERE NOT EXISTS (SELECT 1 FROM lead l WHERE l.session_id = s.id)
    ), ranked AS (
      SELECT id, last_seen_at,
             last_seen_at < CASE WHEN clicked THEN ${clicked}::timestamptz
                                 ELSE ${plain}::timestamptz END AS aged,
             row_number() OVER (
               PARTITION BY last_seen_at < CASE WHEN clicked THEN ${clicked}::timestamptz
                                                ELSE ${plain}::timestamptz END
               ORDER BY clicked DESC, last_seen_at DESC, id) AS place
        FROM idle
    ), due AS (
      SELECT id, aged FROM ranked
       WHERE aged OR (place > ${cap} AND last_seen_at < ${dayAgo})
    )`;
  // The banner rows of these visits, and of visits already gone. A day old by this process's clock and by
  // the database's: its trigger refuses younger ones, and one refused row would fail the whole delete.
  const orphan = Prisma.sql`
    c.lead_id IS NULL AND c.session_id IS NOT NULL AND c.recorded_at < ${dayAgo}
    AND c.recorded_at < now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM lead l WHERE l.session_id = c.session_id)`;
  const gone = Prisma.sql`
    NOT EXISTS (SELECT 1 FROM attribution_session s WHERE s.id = c.session_id)`;
  const tally = Prisma.sql`
    SELECT count(*) FILTER (WHERE aged) AS aged, count(*) FILTER (WHERE NOT aged) AS capped`;
  if (!apply) {
    const [visits] = await prisma.$queryRaw<{ aged: bigint; capped: bigint }[]>`
      ${due} ${tally} FROM due`;
    const consent = await prisma.$queryRaw<{ n: bigint }[]>`
      ${due}
      SELECT count(*) AS n FROM consent_record c
       WHERE ${orphan} AND (${gone} OR c.session_id IN (SELECT id FROM due))`;
    return {
      visitsWithoutLead: Number(visits?.aged ?? 0),
      visitsOverCap: Number(visits?.capped ?? 0),
      consentOfDeletedVisits: count(consent),
    };
  }
  const [visits] = await prisma.$queryRaw<{ aged: bigint; capped: bigint }[]>`
    ${due}, deleted AS (
      DELETE FROM attribution_session s USING due WHERE s.id = due.id RETURNING due.aged
    ) ${tally} FROM deleted`;
  const consent =
    await prisma.$executeRaw`DELETE FROM consent_record c WHERE ${orphan} AND ${gone}`;
  return {
    visitsWithoutLead: Number(visits?.aged ?? 0),
    visitsOverCap: Number(visits?.capped ?? 0),
    consentOfDeletedVisits: consent,
  };
}

/** Completed and cancelled jobs past their time. A database with no queue schema has none. */
async function jobRetention(
  prisma: PrismaClient,
  options: { apply: boolean; cutoff: Date; schema: string },
): Promise<number> {
  const { apply, cutoff, schema } = options;
  // It goes into SQL text.
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new TypeError(`not a schema name: ${schema}`);
  const [found] = await prisma.$queryRawUnsafe<{ present: boolean }[]>(
    "SELECT to_regclass($1) IS NOT NULL AS present",
    `${schema}.job`,
  );
  if (!found?.present) return 0;
  const where = `FROM ${schema}.job WHERE name = ANY($1::text[])
    AND state IN ('completed', 'cancelled') AND completed_on < $2`;
  const queues = APP_QUEUES.map((q) => q.name);
  if (apply) return prisma.$executeRawUnsafe(`DELETE ${where}`, queues, cutoff);
  return count(await prisma.$queryRawUnsafe(`SELECT count(*) AS n ${where}`, queues, cutoff));
}

export async function retention(
  prisma: PrismaClient,
  options: RetentionOptions,
): Promise<RetentionResult> {
  const now = options.now ?? new Date();
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const { apply } = options;

  const newest = await prisma.heartbeat.groupBy({ by: ["source"], _max: { id: true } });
  const heartbeats = {
    createdAt: { lt: before(RETENTION_DAYS.heartbeats) },
    id: { notIn: newest.flatMap((n) => (n._max.id === null ? [] : [n._max.id])) },
  };
  const runs = { startedAt: { lt: before(RETENTION_DAYS.reconciliationRuns) } };
  const visits = await visitRetention(prisma, {
    apply,
    now,
    cap: options.maxVisitsWithoutLead ?? MAX_VISITS_WITHOUT_LEAD,
  });
  const finishedJobs = await jobRetention(prisma, {
    apply,
    cutoff: before(RETENTION_DAYS.finishedJobs),
    schema: options.pgBossSchema ?? "pgboss",
  });
  const leadCutoff = before(RETENTION_DAYS.leadPersonalData);
  const old = await prisma.lead.findMany({
    where: { submittedAt: { lt: leadCutoff }, piiPurgedAt: null },
    select: { id: true },
    orderBy: { submittedAt: "asc" },
    take: LEADS_PER_RUN,
  });
  const due = new Set<string>();
  for (const { id } of old) {
    if (due.has(id)) continue;
    const person = await samePerson(prisma, { leadId: id });
    // Erasure takes all of a person's leads, so one newer submission keeps them all for now.
    if (person.some((l) => l.submittedAt >= leadCutoff)) continue;
    for (const lead of person) if (!lead.piiPurgedAt) due.add(lead.id);
    if (apply) await erase(prisma, { leadId: id }, true);
  }
  const tickets = await prisma.ticketSubject.findMany({
    where: {
      receivedAt: { lt: before(RETENTION_DAYS.ticketPersonalData) },
      piiPurgedAt: null,
    },
    select: { id: true },
    orderBy: { receivedAt: "asc" },
    take: TICKETS_PER_RUN,
  });
  if (apply) {
    for (const { id } of tickets) await prisma.$transaction((tx) => purgeTicketPii(tx, id));
  }
  const result = {
    applied: apply,
    heartbeats: apply
      ? (await prisma.heartbeat.deleteMany({ where: heartbeats })).count
      : await prisma.heartbeat.count({ where: heartbeats }),
    reconciliationRuns: apply
      ? (await prisma.reconciliationRun.deleteMany({ where: runs })).count
      : await prisma.reconciliationRun.count({ where: runs }),
    ...visits,
    finishedJobs,
    leadPersonalData: due.size,
    ticketPersonalData: tickets.length,
  };
  const [size] = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT pg_database_size(current_database()) AS bytes`;
  return { ...result, databaseMegabytes: Math.round(Number(size?.bytes ?? 0) / 1024 / 1024) };
}

export async function runRetention(args: { apply: boolean }): Promise<boolean> {
  loadRootEnvFile();
  const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  try {
    console.log(logLine({ retention: await retention(prisma, args) }));
    if (!args.apply) console.log("Dry run: nothing changed. Add --apply to delete.");
    return true;
  } catch (error) {
    console.error(errorText(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}

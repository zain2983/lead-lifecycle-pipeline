import { parseArgs } from "node:util";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { erase, samePerson } from "./erase.ts";

/**
 * How long each kind of row is kept, in days. Chosen for a demo; a real business sets them with whoever
 * answers for its privacy notice. Not touched: the delivery ledger and consent records (append-only, and
 * free of personal data), conversions and CRM events (reconciliation counts them), and pg-boss jobs (each
 * queue has its own retention).
 */
export const RETENTION_DAYS = {
  /** "A runtime was alive" rows. The newest of each source stays. */
  heartbeats: 30,
  /** Stored reconciliation runs and their rows. */
  reconciliationRuns: 180,
  /** Visits that never became a lead: their click IDs and user agent have no further use. */
  visitsWithoutLead: 90,
  /**
   * A person's data, once all their leads are older than this: past Google's 90-day click window and a year
   * of reporting.
   */
  leadPersonalData: 400,
} as const;

export const RETENTION_USAGE = `usage: pnpm ops retention [--apply]

  retention      delete heartbeats older than ${RETENTION_DAYS.heartbeats} days, reconciliation runs older than ${RETENTION_DAYS.reconciliationRuns}, visits
                 without a lead older than ${RETENTION_DAYS.visitsWithoutLead}, and erase the personal data of leads older than ${RETENTION_DAYS.leadPersonalData}
                 (at most 500 a run). Without --apply it only counts them.`;

export function parseRetentionArgs(argv: readonly string[]): { apply: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: { apply: { type: "boolean" } },
    strict: true,
  });
  return { apply: values.apply ?? false };
}

export const LEADS_PER_RUN = 500;

export interface RetentionResult {
  applied: boolean;
  heartbeats: number;
  reconciliationRuns: number;
  visitsWithoutLead: number;
  leadPersonalData: number;
}

export async function retention(
  prisma: PrismaClient,
  options: { apply: boolean; now?: Date },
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
  const visitCutoff = before(RETENTION_DAYS.visitsWithoutLead);
  // `lead.session_id` is deliberately not a foreign key, so the "no lead" test is a join written out.
  const visits = apply
    ? await prisma.$executeRaw`
        DELETE FROM attribution_session s
         WHERE s.last_seen_at < ${visitCutoff}
           AND NOT EXISTS (SELECT 1 FROM lead l WHERE l.session_id = s.id)`
    : Number(
        (
          await prisma.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM attribution_session s
             WHERE s.last_seen_at < ${visitCutoff}
               AND NOT EXISTS (SELECT 1 FROM lead l WHERE l.session_id = s.id)`
        )[0]?.n ?? 0,
      );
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
  return {
    applied: apply,
    heartbeats: apply
      ? (await prisma.heartbeat.deleteMany({ where: heartbeats })).count
      : await prisma.heartbeat.count({ where: heartbeats }),
    reconciliationRuns: apply
      ? (await prisma.reconciliationRun.deleteMany({ where: runs })).count
      : await prisma.reconciliationRun.count({ where: runs }),
    visitsWithoutLead: visits,
    leadPersonalData: due.size,
  };
}

export async function runRetention(args: { apply: boolean }): Promise<boolean> {
  loadRootEnvFile();
  const prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  try {
    console.log(JSON.stringify({ retention: await retention(prisma, args) }));
    if (!args.apply) console.log("Dry run: nothing changed. Add --apply to delete.");
    return true;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}

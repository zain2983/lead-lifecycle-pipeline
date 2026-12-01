import type { AdDestinationName, ErrorClass } from "@repo/core";
import { Prisma, type PrismaClient } from "@repo/db";
import { type PgBoss, prismaTxDb } from "@repo/queue";
import { QUEUE_OF } from "./deliver.ts";
import { sendJob } from "./jobs.ts";
import { reopenRow } from "./ledger.ts";

/**
 * Send rows again after their cause was fixed (`pnpm ops redeliver`). A `rejected` row has no job left to
 * replay: the platform answered, and the job completed. Reopening the row and making its send job commit
 * together, so a second run finds nothing to do and no row is sent twice. Routing runs again at send time:
 * an event now too old, or without consent, is withheld.
 */
export interface RedeliverOptions {
  destination: AdDestinationName;
  /** Rows whose state last changed at or after this time. */
  since: Date;
  states?: readonly ("rejected" | "unknown")[];
  /** Only rows whose last attempt has this class. */
  errorClass?: ErrorClass;
  /** Only this event. */
  conversionEventId?: string;
  /** Without it nothing changes. */
  apply?: boolean;
  now?: () => Date;
  transaction?: { timeout: number; maxWait: number };
}

export interface RedeliverItem {
  conversionEventId: string;
  destination: AdDestinationName;
  state: string;
  reason: string | null;
  errorClass: string | null;
  action: "would_reopen" | "reopened" | "skip";
  why?: string;
}

export async function redeliver(
  prisma: PrismaClient,
  boss: PgBoss,
  options: RedeliverOptions,
): Promise<RedeliverItem[]> {
  const { destination, since, states = ["rejected"], apply = false } = options;
  const now = options.now ?? (() => new Date());
  const rows = await prisma.deliveryStatus.findMany({
    where: {
      destination,
      state: { in: [...states] },
      updatedAt: { gte: since },
      ...(options.conversionEventId ? { conversionEventId: options.conversionEventId } : {}),
    },
    orderBy: [{ updatedAt: "asc" }, { conversionEventId: "asc" }],
  });
  const items: RedeliverItem[] = [];
  for (const { conversionEventId, state, reason } of rows) {
    const last = await prisma.deliveryAttempt.findFirst({
      where: { conversionEventId, destination },
      orderBy: { attemptNumber: "desc" },
    });
    const errorClass = last?.errorClass ?? null;
    if (options.errorClass && errorClass !== options.errorClass) continue;
    const item = { conversionEventId, destination, state, reason, errorClass };
    if (!apply) {
      items.push({ ...item, action: "would_reopen" });
      continue;
    }
    const outcome = await prisma.$transaction(async (tx) => {
      const at = now();
      const reopened = await reopenRow(tx, { conversionEventId, destination }, states, at);
      if (!reopened.reopened) return reopened;
      // The fix may be on the CRM record: the send reads it again.
      await tx.conversionEvent.update({
        where: { id: conversionEventId },
        data: { crmClicks: Prisma.DbNull },
      });
      const job = sendJob(QUEUE_OF[destination], conversionEventId, at);
      await boss.send(job.queue, job.data, {
        id: job.id,
        singletonKey: job.singletonKey,
        db: prismaTxDb(tx),
      });
      return reopened;
    }, options.transaction);
    items.push(
      outcome.reopened
        ? { ...item, action: "reopened" }
        : { ...item, action: "skip", why: outcome.why },
    );
  }
  return items;
}

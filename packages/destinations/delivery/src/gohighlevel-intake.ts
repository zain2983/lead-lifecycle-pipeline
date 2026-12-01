import { deterministicJobId, logLine } from "@repo/core";
import {
  type GoHighLevelWebhook,
  isOpportunityEvent,
  lockGoHighLevelContact,
  OPPORTUNITY_EVENT_TYPES,
  storeGoHighLevelEvent,
} from "@repo/crm-gohighlevel";
import type { GoHighLevelEvent, Prisma, PrismaClient } from "@repo/db";
import { CONVERSION_RECORD_QUEUE, type PgBoss, prismaTxDb } from "@repo/queue";
import { type GoHighLevelChangeJobData, gohighlevelJobKey } from "./jobs.ts";

/**
 * Store one verified GoHighLevel delivery and queue what follows from it, in **one transaction**
 * (docs/adr/0018-gohighlevel.md, decisions 3 and 8): the row (once per webhook ID), a `conversion-record`
 * job for an opportunity event, and, where a contact event links a contact, a job again for each of that
 * contact's unrecorded opportunity events. Database only: the webhook route runs it before answering. Which
 * stage means what is the worker's business, so every opportunity event is queued.
 */
export interface GoHighLevelIntakeDeps {
  prisma: PrismaClient;
  boss: PgBoss;
  transaction?: { timeout: number; maxWait: number };
  log?: (event: Record<string, unknown>) => void;
}

export interface GoHighLevelIntakeResult {
  /** False: this delivery was stored before. */
  stored: boolean;
  queued: number;
}

async function queueChange(
  tx: Prisma.TransactionClient,
  boss: PgBoss,
  row: GoHighLevelEvent,
  why: "stored" | "linked",
): Promise<void> {
  const data: GoHighLevelChangeJobData = {
    kind: "gohighlevel_change",
    ghlChangeId: row.id.toString(),
  };
  await boss.send(CONVERSION_RECORD_QUEUE, data, {
    id: deterministicJobId(`${CONVERSION_RECORD_QUEUE}:${row.dedupeKey}:${why}`),
    singletonKey: gohighlevelJobKey(row),
    db: prismaTxDb(tx),
  });
}

export async function ingestGoHighLevelEvent(
  deps: GoHighLevelIntakeDeps,
  event: GoHighLevelWebhook,
): Promise<GoHighLevelIntakeResult> {
  const log = deps.log ?? ((line: Record<string, unknown>) => console.info(logLine(line)));
  const { locationId, contactId } = event;
  const result = await deps.prisma.$transaction(async (tx) => {
    if (contactId) await lockGoHighLevelContact(tx, locationId, contactId);
    const { row, linked } = await storeGoHighLevelEvent(tx, event);
    if (!row) return { stored: false, queued: 0, rowId: null };
    let queued = 0;
    if (isOpportunityEvent(row.eventType)) {
      await queueChange(tx, deps.boss, row, "stored");
      queued++;
    }
    if (linked && contactId) {
      const waiting = await tx.goHighLevelEvent.findMany({
        where: {
          locationId,
          contactId,
          eventType: { in: [...OPPORTUNITY_EVENT_TYPES] },
          conversionEventId: null,
          id: { not: row.id },
        },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      });
      for (const change of waiting) await queueChange(tx, deps.boss, change, "linked");
      queued += waiting.length;
    }
    return { stored: true, queued, rowId: row.id.toString() };
  }, deps.transaction);
  // Only after the commit. IDs and the type only.
  const { rowId, ...summary } = result;
  log({
    msg: "gohighlevel event",
    eventType: event.type,
    locationId,
    objectId: event.objectId,
    rowId,
    ...summary,
  });
  return summary;
}

import { errorText } from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { isSalesforceEntity, parseRecord } from "./events.ts";
import type { SalesforceRecordReader } from "./reread.ts";
import { applyLeadKnowledge, lockSalesforceOrg } from "./store.ts";

export interface RereadSummary {
  done: number;
  notFound: number;
  /** No answer, or one that couldn't be read: still pending. */
  unanswered: number;
}

export interface RereadDeps {
  prisma: PrismaClient;
  reader: SalesforceRecordReader;
  orgId: string;
  /** In the same transaction as the links it reports, e.g. to queue the changes that waited for them. */
  onLinked?: (tx: Prisma.TransactionClient, recordIds: string[]) => Promise<void>;
  transaction?: { timeout: number; maxWait: number };
  limit?: number;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}

/**
 * Re-read the records of gap events, oldest first. The answer is kept on the row and may link the record. It
 * never makes a conversion event: it shows a value now, not who set it or when (ADR 0013, decision 7).
 * Overflow and wildcard rows (`resync_needed`) name no record and are left for a person.
 */
export async function rereadPending(deps: RereadDeps): Promise<RereadSummary> {
  const { prisma, reader, orgId } = deps;
  const now = deps.now ?? (() => new Date());
  const pending = await prisma.salesforceChangeEvent.findMany({
    where: { orgId, rereadStatus: "pending" },
    orderBy: [{ commitTimestamp: "asc" }, { id: "asc" }],
    take: deps.limit ?? 100,
  });
  const summary: RereadSummary = { done: 0, notFound: 0, unanswered: 0 };
  for (const row of pending) {
    if (!isSalesforceEntity(row.entityName)) continue;
    let found: ReturnType<typeof parseRecord> | null;
    try {
      const record = await reader.read(row.entityName, row.recordId);
      found = record === null ? null : parseRecord(row.entityName, record);
    } catch (error) {
      summary.unanswered++;
      deps.log?.({ msg: "salesforce re-read failed", changeId: row.id, error: errorText(error) });
      continue;
    }
    await prisma.$transaction(async (tx) => {
      await lockSalesforceOrg(tx, orgId);
      await tx.salesforceChangeEvent.update({
        where: { id: row.id },
        data: {
          rereadStatus: found ? "done" : "not_found",
          rereadAt: now(),
          ...(found ? { rereadResult: { ...found.fields } } : {}),
        },
      });
      if (found && row.entityName === "Lead") {
        const linked = await applyLeadKnowledge(tx, orgId, row.recordId, found);
        if (linked.length > 0) await deps.onLinked?.(tx, linked);
      }
    }, deps.transaction);
    if (found) summary.done++;
    else summary.notFound++;
  }
  return summary;
}

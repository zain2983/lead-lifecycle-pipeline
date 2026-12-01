import { createHash } from "node:crypto";
import type { PrismaClient } from "@repo/db";
import { type RetractionRow, renderRetractionFile } from "./adjustment-file.ts";

/**
 * Reading a correction batch and deciding it (the console and the CLI). Needs the database only: nothing
 * here can send anything.
 */

/** What an item's `result` holds from preparation on. IDs and reason codes; no personal data but a note. */
export interface ItemRecord {
  confirmation: { kind: string; by: string; at: string; evidenceRef: string; note?: string };
  /** What the ledger said about the original when the item was made. */
  original: { state: string; ingestSent: boolean; reason: string | null };
  why: string;
  /** Set when the item is a row of the upload file. */
  row?: RetractionRow;
  /** The last day Google processes an adjustment for it. */
  deadline: string;
  /** What a restatement was answered, as received (redacted). */
  platform?: unknown;
  /** What a person brought back about an uploaded row (`upload-results.ts`). */
  upload?: unknown;
}

export const itemRecord = (result: unknown) => (result ?? {}) as ItemRecord;

export async function loadBatch(prisma: PrismaClient, batchId: string) {
  return prisma.correctionBatch.findUnique({
    where: { id: batchId },
    include: {
      items: {
        orderBy: { conversionEventId: "asc" },
        include: { conversionEvent: { select: { action: true, eventId: true, eventTime: true } } },
      },
    },
  });
}

export type Batch = NonNullable<Awaited<ReturnType<typeof loadBatch>>>;

/** The upload file this batch's items make, or null when none of them belongs in one. */
export function batchFile(batch: Batch): string | null {
  if (batch.path !== "ui_file") return null;
  const rows = batch.items.flatMap((item) => {
    const { row } = itemRecord(item.result);
    return row ? [row] : [];
  });
  return rows.length > 0 ? renderRetractionFile(rows) : null;
}

/** A fingerprint of everything an approval approves: the items, their totals and the file. */
export function batchFingerprint(batch: Batch): string {
  const items = batch.items.map((item) => [
    item.id,
    item.kind,
    item.reason,
    item.status,
    item.restatedValue?.toString() ?? null,
    item.currency,
  ]);
  return createHash("sha256")
    .update(JSON.stringify([batch.id, items, batchFile(batch)]), "utf8")
    .digest("hex");
}

export async function listBatches(prisma: PrismaClient, limit = 50) {
  const found = await prisma.correctionBatch.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true },
  });
  const batches = await Promise.all(found.map(({ id }) => loadBatch(prisma, id)));
  return batches.filter((batch): batch is Batch => batch !== null);
}

export type BatchDecision =
  | "decided"
  | "already_decided"
  | "not_found"
  | "changed"
  | "nothing_to_decide";

/**
 * A person's decision on a batch, the first one wins. `fingerprint` is what they were shown: if the batch
 * differs now, nothing is decided.
 */
export async function decideBatch(
  prisma: PrismaClient,
  batchId: string,
  decision: { approved: boolean; approver: string; fingerprint: string },
  now: Date = new Date(),
): Promise<BatchDecision> {
  const batch = await loadBatch(prisma, batchId);
  if (!batch) return "not_found";
  if (batch.path === "not_correctable") return "nothing_to_decide";
  if (batch.decision) return "already_decided";
  if (decision.fingerprint !== batchFingerprint(batch)) return "changed";
  const { count } = await prisma.correctionBatch.updateMany({
    where: { id: batchId, decision: null },
    data: {
      decision: decision.approved ? "approved" : "rejected",
      approver: decision.approver,
      decidedAt: now,
    },
  });
  return count === 1 ? "decided" : "already_decided";
}

import { createHash } from "node:crypto";
import type { PrismaClient } from "@repo/db";
import { type DeadLetterRow, listDeadLettered, type SchemaOption } from "@repo/queue";

/** Reads behind the dead-letter and delivery-detail pages. Nothing here writes. */

/** JSON with sorted keys, so the hash doesn't depend on how the database returns an object. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** SHA-256 of the request **as stored**, which is redacted: it compares attempts, not what left. */
export function requestHash(requestRedacted: unknown): string {
  return createHash("sha256").update(canonical(requestRedacted), "utf8").digest("hex");
}

export interface DeadLetterView extends DeadLetterRow {
  /** The events the job is about: its own, or those its CRM change recorded. */
  events: string[];
}

export async function deadLetterPage(
  prisma: PrismaClient,
  db: Parameters<typeof listDeadLettered>[0],
  options: SchemaOption = {},
) {
  const rows = await listDeadLettered(db, options);
  const crmIds = rows.flatMap((r) => (r.crmEventId ? [BigInt(r.crmEventId)] : []));
  const recorded = await prisma.conversionEvent.findMany({
    where: { crmEventId: { in: crmIds } },
    select: { id: true, crmEventId: true },
  });
  const dead: DeadLetterView[] = rows.map((row) => ({
    ...row,
    events: row.conversionEventId
      ? [row.conversionEventId]
      : recorded.filter((e) => e.crmEventId?.toString() === row.crmEventId).map((e) => e.id),
  }));
  // Finished without a job left to replay: `ops redeliver`.
  const attention = await prisma.deliveryStatus.findMany({
    where: { state: { in: ["rejected", "partial", "unknown"] } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return { dead, attention };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export async function deliveryDetail(prisma: PrismaClient, conversionEventId: string) {
  if (!UUID.test(conversionEventId)) return null;
  return prisma.conversionEvent.findUnique({
    where: { id: conversionEventId },
    select: {
      id: true,
      eventId: true,
      action: true,
      tier: true,
      recordedBy: true,
      eventTime: true,
      value: true,
      currency: true,
      ruleVersion: true,
      deliveryStatuses: { orderBy: { destination: "asc" } },
      deliveryAttempts: { orderBy: [{ destination: "asc" }, { attemptNumber: "asc" }] },
      deliveryChecks: { orderBy: { id: "asc" } },
    },
  });
}

export type DeliveryDetail = NonNullable<Awaited<ReturnType<typeof deliveryDetail>>>;
export type DeadLetterPageData = Awaited<ReturnType<typeof deadLetterPage>>;

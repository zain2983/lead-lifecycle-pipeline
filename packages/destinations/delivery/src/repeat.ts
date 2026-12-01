import type { AdDestinationName } from "@repo/core";
import type { Prisma } from "@repo/db";
import { PROCESSING, SENDING } from "./ledger.ts";

/** States that say the platform has the conversion, or may have it. */
const REACHED: readonly string[] = ["accepted", "partial", "duplicate", "unknown"];

/**
 * ADR 0005, R10: one website `lead` per person (email address) per site and destination. A submission is a
 * repeat when another one of the same person's has reached this destination or is on its way there, or when
 * an earlier one still may. An earlier one that was withheld or refused doesn't count: nothing of it arrived,
 * and `ops redeliver` of it afterwards finds the later one counted.
 *
 * A purged lead has no email address, so it can't be matched.
 */
export async function isRepeatSubmission(
  db: Pick<Prisma.TransactionClient, "conversionEvent">,
  lead: { id: string; siteId: string | null; email: string | null; submittedAt: Date },
  destination: AdDestinationName,
): Promise<boolean> {
  if (!lead.siteId || !lead.email) return false;
  const others = await db.conversionEvent.findMany({
    where: {
      action: "lead",
      recordedBy: "website",
      leadId: { not: lead.id },
      lead: { siteId: lead.siteId, email: lead.email },
    },
    select: {
      leadId: true,
      eventTime: true,
      routingDecision: true,
      deliveryStatuses: { where: { destination }, select: { state: true, reason: true } },
    },
  });
  return others.some((other) => {
    const status = other.deliveryStatuses[0];
    if (status) {
      if (REACHED.includes(status.state)) return true;
      if (status.state !== "pending") return false;
      if (status.reason === SENDING || status.reason === PROCESSING) return true;
    }
    // Two submissions at the same instant: the lead ID settles which came first.
    const earlier =
      other.eventTime.getTime() - lead.submittedAt.getTime() || (other.leadId < lead.id ? -1 : 1);
    if (earlier > 0) return false;
    if (status) return true;
    // Not routed yet: what was decided when it was recorded.
    const recorded = other.routingDecision as Record<string, { outcome?: string }> | null;
    return recorded?.[destination]?.outcome !== "withhold";
  });
}

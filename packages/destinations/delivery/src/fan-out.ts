import { AD_DESTINATIONS, type AdDestinationName, deterministicJobId } from "@repo/core";
import { crmClicksFor } from "./crm-clicks.ts";
import { deliver, QUEUE_OF, sendsTo } from "./deliver.ts";
import type { DeliveryDeps } from "./deps.ts";

/**
 * One recorded conversion → its destinations. A destination the site or this process isn't set up for is
 * withheld here (`destination_not_configured`), with no job and no HubSpot read. For the others the contact is
 * read once, and each gets a `send` job on its own queue, so one destination's trouble holds back no other.
 */
export interface FanOutSource {
  /** The job fanning out: the same job run again makes the same send jobs. */
  jobId: string;
  /** The send jobs' FIFO key, so one contact's changes reach a destination in order. */
  singletonKey: string;
}

/** Per destination: `queued`, or why it was settled here. */
export type FanOut = Partial<Record<AdDestinationName, string>>;

export async function fanOut(
  deps: DeliveryDeps,
  conversionEventId: string,
  source: FanOutSource,
): Promise<FanOut | null> {
  const now = deps.now?.() ?? new Date();
  const found = await deps.prisma.conversionEvent.findUnique({
    where: { id: conversionEventId },
    include: { lead: { include: { site: true } } },
  });
  if (!found) return null;
  const { lead, ...event } = found;
  const { site } = lead;
  const send = AD_DESTINATIONS.filter(
    (destination) => !lead.piiPurgedAt && site && sendsTo(deps, site, destination, event.action),
  );
  const result: FanOut = {};
  for (const destination of AD_DESTINATIONS) {
    if (send.includes(destination)) continue;
    // Withheld before anything is read: deleted, retracted, or not configured.
    const { state, reason } = await deliver(deps, destination, conversionEventId);
    result[destination] = reason ?? state;
  }
  if (send.length > 0) await crmClicksFor(deps, event, lead, now);
  for (const destination of send) {
    const queue = QUEUE_OF[destination];
    await deps.schedule({
      queue,
      data: { kind: "send", conversionEventId },
      id: deterministicJobId(`${queue}:fan-out:${source.jobId}`),
      singletonKey: source.singletonKey,
      startAfter: now,
    });
    result[destination] = "queued";
  }
  return result;
}

import {
  AD_DESTINATIONS,
  type AdDestinationName,
  CURRENCY,
  conversionEventId,
  conversionValue,
  ROUTING_RULE_VERSION,
} from "@repo/core";
import type { ConversionEvent, Lead, Prisma, Site } from "@repo/db";
import { CONVERSION_QUEUES, type PgBoss, prismaTxDb } from "@repo/queue";
import { decisionsAtRecording } from "./events.ts";
import { leadFacts } from "./facts.ts";
import { sendJob } from "./jobs.ts";
import { isRepeatSubmission } from "./repeat.ts";

export interface WebsiteLeadInput {
  /** The transaction that made the lead, its consent record and its session: all commit together. */
  tx: Prisma.TransactionClient;
  boss: PgBoss;
  lead: Lead;
  site: Site;
  now: Date;
}

export interface WebsiteLeadEvent {
  event: ConversionEvent;
  /** Meta's routing decision for this event says send: the Pixel may fire under the same condition (R5). */
  metaPixelAllowed: boolean;
}

/**
 * The website `lead` conversion of one form submission (PLAN Phase 9.4): one `conversion_event`, whose ID is
 * the browser event ID so the Pixel and the server event deduplicate, and one send job per destination, in
 * the caller's transaction. Whether it is sent is decided by routing when the job runs, never here: an event
 * no rule allows is still recorded, with the reason.
 */
export async function recordWebsiteLead(input: WebsiteLeadInput): Promise<WebsiteLeadEvent> {
  const { tx, boss, lead, site, now } = input;
  if (!lead.browserEventId)
    throw new TypeError("recordWebsiteLead: the lead has no browser event ID");
  const facts = await leadFacts(tx, lead, null, now);
  const repeats: Partial<Record<AdDestinationName, boolean>> = {};
  for (const destination of AD_DESTINATIONS) {
    repeats[destination] = await isRepeatSubmission(tx, lead, destination);
  }
  const decisions = decisionsAtRecording(site, "lead", lead.submittedAt, facts, now, repeats);
  const amount = conversionValue({
    vertical: site.vertical,
    sensitive: site.sensitive,
    action: "lead",
  });
  const event = await tx.conversionEvent.create({
    data: {
      leadId: lead.id,
      eventId: conversionEventId({
        leadId: lead.id,
        action: "lead",
        browserEventId: lead.browserEventId,
      }),
      action: "lead",
      tier: "secondary",
      recordedBy: "website",
      eventTime: lead.submittedAt,
      clickAt: facts.clickAt.google ?? facts.clickAt.meta,
      value: amount,
      currency: amount === null ? null : CURRENCY,
      routingDecision: JSON.parse(JSON.stringify(decisions)),
      ruleVersion: ROUTING_RULE_VERSION,
    },
  });
  for (const queue of CONVERSION_QUEUES) {
    const { data, id, singletonKey, startAfter } = sendJob(queue, event.id, now);
    await boss.send(queue, data, { id, singletonKey, startAfter, db: prismaTxDb(tx) });
  }
  return { event, metaPixelAllowed: decisions.meta?.outcome === "send" };
}

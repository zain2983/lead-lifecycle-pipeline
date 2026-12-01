import { CURRENCY, conversionEventId, conversionValue, ROUTING_RULE_VERSION } from "@repo/core";
import {
  type ConversionContact,
  getConversionContact,
  HubSpotNotInstalledError,
} from "@repo/crm-hubspot";
import type { ConversionEvent, Lead, Prisma, Site } from "@repo/db";
import { storeCrmClicks } from "./crm-clicks.ts";
import type { DeliveryDeps } from "./deps.ts";
import { decisionsAtRecording, storeIdentifiers } from "./events.ts";
import { leadFacts, reportedClickAt } from "./facts.ts";

/**
 * A sales outcome from a CRM other than HubSpot (Salesforce, GoHighLevel) → its `conversion_event`, with the
 * same event ID rule, routing policy and value table as HubSpot's. The same change twice, or the same stage
 * from two changes, makes one event.
 */
export interface CrmConversion {
  lead: Lead;
  site: Site;
  action: Prisma.ConversionEventCreateManyInput["action"];
  tier: "primary" | "secondary";
  recordedBy: "person" | "simulated_sales";
  /** The record's ID for a repeatable action; empty for a once-per-lead one. */
  occurrenceKey: string;
  /** When it happened in the CRM, never when we heard of it. */
  eventTime: Date;
  /** The record's amount. Asked only where the value comes from it. */
  amount: () => Promise<number | null>;
}

export async function createCrmConversion(
  deps: DeliveryDeps,
  input: CrmConversion,
  now: Date,
): Promise<{ event: ConversionEvent; created: boolean }> {
  const { prisma } = deps;
  const { lead, site, action, occurrenceKey } = input;
  const where = { leadId_action_occurrenceKey: { leadId: lead.id, action, occurrenceKey } };
  const existing = await prisma.conversionEvent.findUnique({ where });
  if (existing) return { event: existing, created: false };

  await storeIdentifiers(prisma, lead);
  const contact = await hubSpotContact(deps, lead);
  const facts = await leadFacts(prisma, lead, contact, now);
  // Only a won deal on a site that isn't sensitive takes its value from the record.
  const wantsAmount =
    (action === "closed_won" || action === "admit") && !site.sensitive && site.vertical !== "rehab";
  const value = conversionValue({
    vertical: site.vertical,
    sensitive: site.sensitive,
    action,
    dealAmount: wantsAmount ? await input.amount() : null,
  });
  const { count } = await prisma.conversionEvent.createMany({
    data: [
      {
        leadId: lead.id,
        eventId: conversionEventId({
          leadId: lead.id,
          action,
          occurrenceKey: occurrenceKey || undefined,
        }),
        action,
        occurrenceKey,
        tier: input.tier,
        recordedBy: input.recordedBy,
        eventTime: input.eventTime,
        clickAt: reportedClickAt(facts),
        value,
        currency: value === null ? null : CURRENCY,
        routingDecision: JSON.parse(
          JSON.stringify(decisionsAtRecording(site, action, input.eventTime, facts, now)),
        ),
        ruleVersion: ROUTING_RULE_VERSION,
      },
    ],
    skipDuplicates: true,
  });
  const { id } = await prisma.conversionEvent.findUniqueOrThrow({ where, select: { id: true } });
  await storeCrmClicks(prisma, id, contact, now);
  const event = await prisma.conversionEvent.findUniqueOrThrow({ where });
  return { event, created: count === 1 };
}

/** A lead that is also a HubSpot contact keeps that record's click IDs, as at delivery. */
async function hubSpotContact(deps: DeliveryDeps, lead: Lead): Promise<ConversionContact | null> {
  if (!lead.hubspotPortalId || !lead.hubspotContactId) return null;
  try {
    return await getConversionContact(deps.clientFor(lead.hubspotPortalId), lead.hubspotContactId);
  } catch (error) {
    if (error instanceof HubSpotNotInstalledError) return null;
    throw error;
  }
}

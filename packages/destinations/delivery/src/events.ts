import {
  AD_DESTINATIONS,
  type AdDestinationName,
  type ConversionActionName,
  CURRENCY,
  conversionEventId,
  conversionValue,
  ROUTING_RULE_VERSION,
  type RouteDecision,
  routeToDestination,
} from "@repo/core";
import {
  CLOSED_WON_STAGE,
  type ConversionContact,
  getConversionContact,
  getConversionDeal,
  HubSpotNotInstalledError,
  mapCrmChange,
  SIMULATED_TRIAGE,
  upsertHubSpotDirectLead,
} from "@repo/crm-hubspot";
import type { ConversionEvent, PrismaClient, Site } from "@repo/db";
import { identifiersFor } from "@repo/identity";
import type { ConversionCrmJobData } from "@repo/queue";
import {
  demoLeads,
  evalFixtures,
  type SyntheticLead,
  siteByKey,
  siteRoutingConfig,
} from "@repo/synthetic";
import { storeCrmClicks } from "./crm-clicks.ts";
import type { DeliveryDeps } from "./deps.ts";
import { type LeadFacts, leadFacts, reportedClickAt, siteSendsTo } from "./facts.ts";

/**
 * One HubSpot stage or disposition change → at most one `conversion_event`, whichever of the two queues
 * gets there first (the event ID has no timestamp, and the insert ignores a duplicate).
 */
export type RecordOutcome =
  | { outcome: "event"; event: ConversionEvent; created: boolean }
  | { outcome: "skipped"; reason: string };

const skipped = (reason: string): RecordOutcome => ({ outcome: "skipped", reason });

/** `s<seed>-<set>-<nn>` → the synthetic record, which names the site. */
export function syntheticLead(key: string): SyntheticLead | null {
  const match = /^s(\d{1,9})-(demo|eval)-\d+$/.exec(key);
  if (!match) return null;
  const leads = match[2] === "demo" ? demoLeads(Number(match[1])) : evalFixtures(Number(match[1]));
  return leads.find((lead) => lead.key === key) ?? null;
}

/**
 * The lead's site. A contact made in HubSpot has none; a seeded one gets the site of its synthetic record.
 * Otherwise there is none, and nothing is recorded: without a site we can't tell whether it is sensitive.
 */
export async function siteOf(
  prisma: PrismaClient,
  lead: { id: string; siteId: string | null; syntheticKey: string | null },
): Promise<Site | null> {
  if (lead.siteId) return prisma.site.findUnique({ where: { id: lead.siteId } });
  const record = lead.syntheticKey ? syntheticLead(lead.syntheticKey) : null;
  if (!record) return null;
  const { key, name, domain, vertical, timeZone, sensitive } = siteByKey(record.siteKey);
  // ON CONFLICT DO NOTHING, then read: two jobs may do this at once.
  await prisma.site.createMany({
    data: [
      { key, name, domain, vertical, timeZone, sensitive, routingConfig: siteRoutingConfig(key) },
    ],
    skipDuplicates: true,
  });
  const site = await prisma.site.findUniqueOrThrow({ where: { key } });
  await prisma.lead.updateMany({ where: { id: lead.id, siteId: null }, data: { siteId: site.id } });
  return site;
}

/**
 * A seeded contact's consent lives in its HubSpot properties. It is copied once into `consent_record`,
 * labelled `synthetic_seed`. A contact that isn't synthetic gets nothing here: no record is unspecified.
 */
async function recordSeededConsent(
  prisma: PrismaClient,
  lead: { id: string },
  contact: ConversionContact,
): Promise<void> {
  const p = contact.properties;
  if (!p.fixture_key || !syntheticLead(p.fixture_key)) return;
  const state = (value: string | null) =>
    value === "granted" || value === "denied" ? value : "unspecified";
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`consent:${lead.id}`}, 0))`;
    if ((await tx.consentRecord.count({ where: { leadId: lead.id } })) > 0) return;
    await tx.consentRecord.create({
      data: {
        leadId: lead.id,
        adStorage: "unspecified",
        analyticsStorage: "unspecified",
        adUserData: state(p.consent_ad_user_data),
        adPersonalization: state(p.consent_ad_personalization),
        gpc: p.consent_gpc === "true",
        source: "synthetic_seed",
        recordedAt: contact.createdAt,
      },
    });
  });
}

/** Hash the lead's email and phone once per destination rule set. Nothing for a purged lead. */
export async function storeIdentifiers(
  prisma: PrismaClient,
  lead: { id: string; email: string | null; phone: string | null; piiPurgedAt: Date | null },
): Promise<void> {
  if (lead.piiPurgedAt) return;
  const data = identifiersFor({ email: lead.email, phone: lead.phone }).map((identifier) => ({
    leadId: lead.id,
    ...identifier,
  }));
  if (data.length > 0) await prisma.identifier.createMany({ data, skipDuplicates: true });
}

/** Every destination's decision at the time the event was recorded. Each send routes again. */
export function decisionsAtRecording(
  site: Site,
  action: ConversionActionName,
  eventTime: Date,
  facts: LeadFacts,
  now: Date,
  /** Where this website `lead` is a repeat (R10). */
  repeats: Partial<Record<AdDestinationName, boolean>> = {},
): Record<string, RouteDecision> {
  return Object.fromEntries(
    AD_DESTINATIONS.map((destination) => [
      destination,
      routeToDestination(destination, {
        site,
        action,
        destinationConfigured: siteSendsTo(site, destination),
        websiteEvent: action === "lead",
        repeatSubmission: repeats[destination],
        eventTime,
        now,
        clickIds: facts.clickIds,
        clickIdsNotKept: facts.clickIdsNotKept,
        clickAt: facts.clickAt[destination],
        clickNotAfter: facts.clickNotAfter,
        consent: facts.consent,
        hasClientIp: false,
      }),
    ]),
  );
}

export async function recordConversion(
  deps: DeliveryDeps,
  job: ConversionCrmJobData,
): Promise<RecordOutcome> {
  const { prisma } = deps;
  const now = deps.now?.() ?? new Date();
  const crmEventId = BigInt(job.crmEventId);
  const portalId = BigInt(job.portalId);
  const change = await prisma.crmEvent.findUnique({ where: { id: crmEventId } });
  if (!change?.propertyName) return skipped("crm_event_not_found");

  const mapping = deps.mappingFor(portalId);
  // Dropped before any HubSpot call: values no rule can map.
  const value = change.propertyValue ?? "";
  const mappable =
    job.objectType === "deal"
      ? value === CLOSED_WON_STAGE || value === mapping.showedStageId
      : change.propertyName === "triage_disposition"
        ? ["qualified", "spam", "duplicate"].includes(value)
        : change.propertyName === "lifecyclestage" &&
          ["marketingqualifiedlead", "salesqualifiedlead"].includes(value);
  if (!mappable) return skipped("no rule for this change");

  const hubspot = deps.clientFor(portalId);
  try {
    let contactId = BigInt(job.objectId);
    let dealAmount: number | null = null;
    if (job.objectType === "deal") {
      const deal = await getConversionDeal(hubspot, contactId);
      if (!deal) return skipped("deal_not_found");
      const [only, ...others] = deal.contactIds;
      if (only === undefined) return skipped("deal_has_no_contact");
      // Which of several contacts converted isn't ours to guess.
      if (others.length > 0) return skipped("deal_has_several_contacts");
      contactId = only;
      // Every value we send is labelled USD. A deal in another currency has no value we can state truthfully
      // (converting would be a guess), so the conversion goes without one.
      dealAmount = deal.currency === null || deal.currency === CURRENCY ? deal.amount : null;
    }

    const upsert = await upsertHubSpotDirectLead(
      { prisma, hubspot, transaction: deps.transaction },
      { portalId, contactId },
    );
    if (upsert.outcome === "skipped") return skipped(upsert.reason);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: upsert.leadId } });
    if (lead.piiPurgedAt) return skipped("privacy_deleted");

    const contact = await getConversionContact(hubspot, contactId);
    if (!contact) return skipped("contact_not_found");
    const site = await siteOf(prisma, lead);
    if (!site) return skipped("no_site");

    const approvals = await prisma.approval.count({
      where: { decision: "approved", agentRun: { leadId: lead.id } },
    });
    const outcome = mapCrmChange(
      {
        objectType: job.objectType,
        propertyName: change.propertyName,
        propertyValue: change.propertyValue ?? "",
        changeSource: change.changeSource,
        sourceId: change.sourceId,
      },
      {
        vertical: site.vertical,
        ...mapping,
        approvalRecorded: approvals > 0,
        simulatedTriage: contact.properties.triage_source === SIMULATED_TRIAGE,
      },
    );
    if (outcome.type === "correction_candidate") {
      return skipped(`correction_candidate: ${outcome.reason} (Phase 12)`);
    }
    if (outcome.type === "none") return skipped(outcome.reason);

    await recordSeededConsent(prisma, lead, contact);
    await storeIdentifiers(prisma, lead);
    const facts = await leadFacts(prisma, lead, contact, now);
    const { action } = outcome;
    const repeatable = job.objectType === "deal";
    const occurrenceKey = repeatable ? job.objectId : "";
    const amount = conversionValue({
      vertical: site.vertical,
      sensitive: site.sensitive,
      action,
      dealAmount,
    });
    const eventId = conversionEventId({
      leadId: lead.id,
      action,
      occurrenceKey: occurrenceKey || undefined,
    });
    const { count } = await prisma.conversionEvent.createMany({
      data: [
        {
          leadId: lead.id,
          eventId,
          action,
          occurrenceKey,
          tier: outcome.tier,
          recordedBy: outcome.recordedBy,
          crmEventId,
          // When it happened in HubSpot, never when we heard of it.
          eventTime: change.occurredAt,
          // For reporting by click date: Google's click where known, else Meta's.
          clickAt: reportedClickAt(facts),
          value: amount,
          currency: amount === null ? null : CURRENCY,
          routingDecision: JSON.parse(
            JSON.stringify(decisionsAtRecording(site, action, change.occurredAt, facts, now)),
          ),
          ruleVersion: ROUTING_RULE_VERSION,
        },
      ],
      skipDuplicates: true,
    });
    const where = { leadId_action_occurrenceKey: { leadId: lead.id, action, occurrenceKey } };
    const { id } = await prisma.conversionEvent.findUniqueOrThrow({ where, select: { id: true } });
    // This change's read, which the sends use.
    await storeCrmClicks(prisma, id, contact, now);
    const event = await prisma.conversionEvent.findUniqueOrThrow({ where });
    return { outcome: "event", event, created: count === 1 };
  } catch (error) {
    // A retry can't fix a portal with no install.
    if (error instanceof HubSpotNotInstalledError) return skipped("no_install");
    throw error;
  }
}

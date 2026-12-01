import {
  CURRENCY,
  conversionEventId,
  conversionValue,
  errorText,
  ROUTING_RULE_VERSION,
} from "@repo/core";
import {
  type ConversionContact,
  getConversionContact,
  HubSpotNotInstalledError,
} from "@repo/crm-hubspot";
import {
  mapSalesforceChange,
  parseRecord,
  type RecordFields,
  SALESFORCE_MAPPING_VERSION,
  type SalesforceChange,
} from "@repo/crm-salesforce";
import type { Lead, SalesforceChangeEvent } from "@repo/db";
import { PermanentJobError } from "@repo/queue";
import { storeCrmClicks } from "./crm-clicks.ts";
import { RetryableDeliveryError } from "./deliver.ts";
import type { DeliveryDeps, SalesforceDelivery } from "./deps.ts";
import { decisionsAtRecording, type RecordOutcome, siteOf, storeIdentifiers } from "./events.ts";
import { leadFacts, reportedClickAt } from "./facts.ts";
import type { SalesforceChangeJobData } from "./jobs.ts";

/**
 * One stored Salesforce change → at most one `conversion_event`, the counterpart of `recordConversion` for
 * HubSpot (docs/adr/0014-salesforce-cdc.md): the same event ID rule, routing policy and ledger. What the
 * worker made of the change is written on its row.
 */
export async function recordSalesforceConversion(
  deps: DeliveryDeps,
  job: SalesforceChangeJobData,
): Promise<RecordOutcome> {
  const { prisma, salesforce } = deps;
  // Held in the queue, so `ops replay` can send it once the setting is there.
  if (!salesforce) throw new PermanentJobError("salesforce is not configured", "config");
  const { config } = salesforce;
  const now = deps.now?.() ?? new Date();
  const row = await prisma.salesforceChangeEvent.findUnique({
    where: { id: BigInt(job.changeId) },
  });
  if (!row) return { outcome: "skipped", reason: "change_not_found" };
  if (row.orgId !== config.orgId) return { outcome: "skipped", reason: "other_org" };

  const skip = async (reason: string): Promise<RecordOutcome> => {
    await prisma.salesforceChangeEvent.updateMany({
      // Never over a conversion another job has recorded.
      where: { id: row.id, conversionEventId: null },
      data: { outcome: reason, mappingVersion: SALESFORCE_MAPPING_VERSION, processedAt: now },
    });
    return { outcome: "skipped", reason };
  };
  // A gap or overflow says only that something changed.
  if (row.rereadStatus) return skip("gap_event");

  const change: SalesforceChange = { ...row, fields: row.fields as RecordFields };
  // Why a change converts nothing doesn't depend on the site's vertical, so that is answered first.
  const early = mapSalesforceChange(change, { vertical: "b2b_saas", config });
  if (early.type === "none") return skip(early.reason);

  const link = await prisma.salesforceRecordLink.findUnique({
    where: { orgId_recordId: { orgId: row.orgId, recordId: row.recordId } },
  });
  // The intake queues the change again when a link appears.
  if (!link) return skip("not_linked");
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: link.leadId } });
  if (lead.piiPurgedAt) return skip("privacy_deleted");
  const site = await siteOf(prisma, lead);
  if (!site) return skip("no_site");
  const mapping = mapSalesforceChange(change, { vertical: site.vertical, config });
  if (mapping.type === "none") return skip(mapping.reason);

  const { action, tier, repeatable, recordedBy } = mapping;
  const occurrenceKey = repeatable ? row.recordId : "";
  const where = { leadId_action_occurrenceKey: { leadId: lead.id, action, occurrenceKey } };
  let event = await prisma.conversionEvent.findUnique({ where });
  let created = false;
  if (!event) {
    await storeIdentifiers(prisma, lead);
    const contact = await hubSpotContact(deps, lead);
    const facts = await leadFacts(prisma, lead, contact, now);
    // Only a won deal on a site that isn't sensitive takes its value from the record.
    const wantsAmount =
      (action === "closed_won" || action === "admit") &&
      !site.sensitive &&
      site.vertical !== "rehab";
    const value = conversionValue({
      vertical: site.vertical,
      sensitive: site.sensitive,
      action,
      dealAmount: wantsAmount ? await amountOf(salesforce, row) : null,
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
          tier,
          recordedBy,
          // When it was committed in Salesforce, never when we heard of it.
          eventTime: row.commitTimestamp,
          clickAt: reportedClickAt(facts),
          value,
          currency: value === null ? null : CURRENCY,
          routingDecision: JSON.parse(
            JSON.stringify(decisionsAtRecording(site, action, row.commitTimestamp, facts, now)),
          ),
          ruleVersion: ROUTING_RULE_VERSION,
        },
      ],
      skipDuplicates: true,
    });
    created = count === 1;
    event = await prisma.conversionEvent.findUniqueOrThrow({ where });
    await storeCrmClicks(prisma, event.id, contact, now);
    event = await prisma.conversionEvent.findUniqueOrThrow({ where });
  }
  await prisma.salesforceChangeEvent.update({
    where: { id: row.id },
    data: {
      leadId: lead.id,
      conversionEventId: event.id,
      outcome: "converted",
      mappingVersion: SALESFORCE_MAPPING_VERSION,
      processedAt: now,
    },
  });
  return { outcome: "event", event, created };
}

/**
 * An unchanged field is empty in a change event, so an amount the change didn't set is read from the record.
 * With no reader there is none: a value is never invented.
 */
async function amountOf(
  salesforce: SalesforceDelivery,
  row: SalesforceChangeEvent,
): Promise<number | null> {
  const inEvent =
    row.changeType === "CREATE" ||
    row.changedFields.includes("Amount") ||
    row.nulledFields.includes("Amount");
  if (inEvent) return (row.fields as RecordFields).Amount ?? null;
  if (!salesforce.reader) return null;
  try {
    const record = await salesforce.reader.read("Opportunity", row.recordId);
    return record === null ? null : (parseRecord("Opportunity", record).fields.Amount ?? null);
  } catch (error) {
    throw new RetryableDeliveryError(`salesforce read: ${errorText(error)}`, "transient");
  }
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

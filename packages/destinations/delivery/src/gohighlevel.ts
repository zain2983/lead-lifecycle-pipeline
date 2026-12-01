import { deterministicJobId, errorText } from "@repo/core";
import {
  GOHIGHLEVEL_MAPPING_VERSION,
  GoHighLevelError,
  type GoHighLevelReader,
  isOwnWrite,
  linkContactByEmail,
  lockGoHighLevelContact,
  mapGoHighLevelChange,
  OPPORTUNITY_EVENT_TYPES,
} from "@repo/crm-gohighlevel";
import type { GoHighLevelEvent } from "@repo/db";
import { CONVERSION_RECORD_QUEUE, PermanentJobError } from "@repo/queue";
import { createCrmConversion } from "./crm-conversion.ts";
import { RetryableDeliveryError } from "./deliver.ts";
import type { DeliveryDeps } from "./deps.ts";
import { type RecordOutcome, siteOf } from "./events.ts";
import { type GoHighLevelChangeJobData, gohighlevelJobKey } from "./jobs.ts";

/**
 * One stored GoHighLevel delivery → at most one `conversion_event`, the counterpart of `recordConversion` for
 * HubSpot (docs/adr/0018-gohighlevel.md): the same event ID rule, routing policy and ledger. What the worker
 * made of the change is written on its row.
 */
export async function recordGoHighLevelConversion(
  deps: DeliveryDeps,
  job: GoHighLevelChangeJobData,
): Promise<RecordOutcome> {
  const { prisma, gohighlevel } = deps;
  // Held in the queue, so `ops replay` can send it once the setting is there.
  if (!gohighlevel) throw new PermanentJobError("gohighlevel is not configured", "config");
  const { config, reader } = gohighlevel;
  const now = deps.now?.() ?? new Date();
  const row = await prisma.goHighLevelEvent.findUnique({
    where: { id: BigInt(job.ghlChangeId) },
  });
  if (!row) return { outcome: "skipped", reason: "change_not_found" };
  if (!config.locationIds.includes(row.locationId)) {
    return { outcome: "skipped", reason: "other_location" };
  }

  const skip = async (reason: string): Promise<RecordOutcome> => {
    await prisma.goHighLevelEvent.updateMany({
      // Never over a conversion another job has recorded.
      where: { id: row.id, conversionEventId: null },
      data: { outcome: reason, mappingVersion: GOHIGHLEVEL_MAPPING_VERSION, processedAt: now },
    });
    return { outcome: "skipped", reason };
  };

  const ownWrite = await isOwnWrite(prisma, row);
  // Why a change converts nothing doesn't depend on the site's vertical, so that is answered first.
  const early = mapGoHighLevelChange(row, { vertical: "b2b_saas", config, ownWrite });
  if (early.type === "none") return skip(early.reason);

  const contactId = row.contactId ?? (await readContactId(reader, row));
  if (!contactId) return skip("field_missing");
  if (!row.contactId) {
    await prisma.goHighLevelEvent.update({ where: { id: row.id }, data: { contactId } });
  }
  const link = await linkFor(deps, row, contactId, now);
  // The intake queues the change again when a link appears.
  if (!link) return skip("not_linked");
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: link.leadId } });
  if (lead.piiPurgedAt) return skip("privacy_deleted");
  const site = await siteOf(prisma, lead);
  if (!site) return skip("no_site");
  const mapping = mapGoHighLevelChange(row, { vertical: site.vertical, config, ownWrite });
  if (mapping.type === "none") return skip(mapping.reason);

  const { action, tier, repeatable, recordedBy } = mapping;
  const { event, created } = await createCrmConversion(
    deps,
    {
      lead,
      site,
      action,
      tier,
      recordedBy,
      occurrenceKey: repeatable ? row.objectId : "",
      // The signed body's time, never when we heard of it.
      eventTime: row.occurredAt,
      amount: () => amountOf(reader, row),
    },
    now,
  );
  await prisma.goHighLevelEvent.update({
    where: { id: row.id },
    data: {
      leadId: lead.id,
      conversionEventId: event.id,
      outcome: "converted",
      mappingVersion: GOHIGHLEVEL_MAPPING_VERSION,
      processedAt: now,
    },
  });
  return { outcome: "event", event, created };
}

/** A failed read ends the job in its error class; HighLevel's wait goes with it. */
async function reading<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const message = `gohighlevel read: ${errorText(error)}`;
    const known = error instanceof GoHighLevelError ? error : null;
    const errorClass = known?.errorClass ?? "transient";
    if (["transient", "rate_limited", "retry_later"].includes(errorClass)) {
      throw new RetryableDeliveryError(message, errorClass, known?.retryAfterMs);
    }
    throw new PermanentJobError(message, errorClass, { cause: error });
  }
}

/** The one thing about an opportunity that a later read can't get wrong enough to matter: whose it is. */
async function readContactId(
  reader: GoHighLevelReader | undefined,
  row: GoHighLevelEvent,
): Promise<string | null> {
  if (!reader) return null;
  const found = await reading(() => reader.opportunity(row.locationId, row.objectId));
  return found?.contactId ?? null;
}

/**
 * The contact's lead. With none yet, the contact is read for its address; a link made that way queues the
 * contact's other unrecorded changes again, as a contact event does.
 */
async function linkFor(deps: DeliveryDeps, row: GoHighLevelEvent, contactId: string, now: Date) {
  const { prisma } = deps;
  const { locationId } = row;
  const where = { locationId_contactId: { locationId, contactId } };
  const known = await prisma.goHighLevelContactLink.findUnique({ where });
  const reader = deps.gohighlevel?.reader;
  if (known || !reader) return known;
  const email = (await reading(() => reader.contact(locationId, contactId)))?.email;
  if (!email) return null;
  await prisma.$transaction(async (tx) => {
    await lockGoHighLevelContact(tx, locationId, contactId);
    const link = { locationId, contactId, email, matchedBy: "contact_read" } as const;
    if ((await linkContactByEmail(tx, link)) !== "linked") return;
    const waiting = await tx.goHighLevelEvent.findMany({
      where: {
        locationId,
        contactId,
        eventType: { in: [...OPPORTUNITY_EVENT_TYPES] },
        conversionEventId: null,
        outcome: "not_linked",
        id: { not: row.id },
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    });
    // Queued before the commit: if queueing fails the link isn't made, and the retry does both. A job
    // that runs early finds no link and waits for this lock to make its own.
    for (const change of waiting) {
      await deps.schedule({
        queue: CONVERSION_RECORD_QUEUE,
        data: { kind: "gohighlevel_change", ghlChangeId: change.id.toString() },
        id: deterministicJobId(`${CONVERSION_RECORD_QUEUE}:${change.dedupeKey}:linked`),
        singletonKey: gohighlevelJobKey(change),
        startAfter: now,
      });
    }
  }, deps.transaction);
  return prisma.goHighLevelContactLink.findUnique({ where });
}

/** The webhook's amount, or the record's where it carried none. With neither there is no value. */
async function amountOf(
  reader: GoHighLevelReader | undefined,
  row: GoHighLevelEvent,
): Promise<number | null> {
  if (row.monetaryValue !== null) return row.monetaryValue;
  if (!reader) return null;
  const found = await reading(() => reader.opportunity(row.locationId, row.objectId));
  return found?.monetaryValue ?? null;
}

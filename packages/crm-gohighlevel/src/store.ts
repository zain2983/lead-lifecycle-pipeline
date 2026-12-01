import { isReservedEmail } from "@repo/core";
import type { GoHighLevelEvent, Prisma, PrismaClient } from "@repo/db";
import { type GoHighLevelWebhook, gohighlevelDedupeKey } from "./events.ts";
import { type GoHighLevelChange, judgedFields } from "./mapping.ts";

/**
 * Stored deliveries, contact links and our own writes (docs/adr/0018-gohighlevel.md, decisions 3, 5 and 8).
 * The functions taking a transaction expect it to hold `lockGoHighLevelContact` where there is a contact: a
 * link and the changes waiting for it must not be written past each other.
 */
type Tx = Prisma.TransactionClient;

/** `pg_advisory_xact_lock` on (location, contact); released at commit or rollback. */
export async function lockGoHighLevelContact(tx: Tx, locationId: string, contactId: string) {
  const name = `gohighlevel-contact:${locationId}:${contactId}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${name}, 0))`;
}

export type LinkMethod = "email" | "contact_read" | "manual";

export type EmailLinkOutcome =
  | "linked"
  | "already_linked"
  | "email_not_reserved"
  | "no_lead_with_email"
  | "email_matches_several_sites";

/**
 * Match a contact's address to a stored lead: reserved domains only, never a purged lead, and only when
 * every match is of one site. The oldest submission gets the link, as for HubSpot contacts. A contact that
 * has a link keeps it. The address isn't stored.
 */
export async function linkContactByEmail(
  tx: Tx,
  input: { locationId: string; contactId: string; email: string; matchedBy: LinkMethod },
): Promise<EmailLinkOutcome> {
  const { locationId, contactId, matchedBy } = input;
  const where = { locationId_contactId: { locationId, contactId } };
  if (await tx.goHighLevelContactLink.findUnique({ where })) return "already_linked";
  const email = input.email.trim().toLowerCase();
  if (!isReservedEmail(email)) return "email_not_reserved";
  const leads = await tx.lead.findMany({
    where: { email, piiPurgedAt: null },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    select: { id: true, siteId: true },
  });
  const [oldest] = leads;
  if (!oldest) return "no_lead_with_email";
  if (new Set(leads.flatMap((lead) => lead.siteId ?? [])).size > 1) {
    return "email_matches_several_sites";
  }
  const { count } = await tx.goHighLevelContactLink.createMany({
    data: [{ locationId, contactId, leadId: oldest.id, matchedBy }],
    skipDuplicates: true,
  });
  if (count === 0) return "already_linked";
  await tx.goHighLevelEvent.updateMany({
    where: { locationId, contactId, leadId: null },
    data: { leadId: oldest.id },
  });
  return "linked";
}

export interface StoredEvent {
  /** Null: this delivery was stored before. */
  row: GoHighLevelEvent | null;
  /** The contact got its link while storing. */
  linked: boolean;
}

/**
 * One delivery → one row, once (ON CONFLICT DO NOTHING on the dedupe key), plus the link a contact event's
 * address makes possible.
 */
export async function storeGoHighLevelEvent(
  tx: Tx,
  event: GoHighLevelWebhook,
): Promise<StoredEvent> {
  const { locationId, contactId, email } = event;
  const link = contactId
    ? await tx.goHighLevelContactLink.findUnique({
        where: { locationId_contactId: { locationId, contactId } },
      })
    : null;
  const [row] = await tx.goHighLevelEvent.createManyAndReturn({
    data: [
      {
        dedupeKey: gohighlevelDedupeKey(event),
        locationId,
        webhookId: event.webhookId,
        eventType: event.type,
        objectId: event.objectId,
        contactId,
        pipelineId: event.pipelineId,
        pipelineStageId: event.pipelineStageId,
        status: event.status,
        monetaryValue: event.monetaryValue,
        occurredAt: event.occurredAt,
        leadId: link?.leadId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  if (!row) return { row: null, linked: false };
  if (!contactId || !email) return { row, linked: false };
  const outcome = await linkContactByEmail(tx, {
    locationId,
    contactId,
    email,
    matchedBy: "email",
  });
  if (outcome !== "linked") return { row, linked: false };
  return {
    row: await tx.goHighLevelEvent.findUniqueOrThrow({ where: { id: row.id } }),
    linked: true,
  };
}

/** A registered write counts for a change timed from this long before it… */
export const OWN_WRITE_BEFORE_MS = 5 * 60_000;
/** …to this long after it. */
export const OWN_WRITE_AFTER_MS = 10 * 60_000;

export interface OwnWrite {
  locationId: string;
  opportunityId: string;
  field: "stage" | "status";
  /** The stage ID, or the status. */
  value: string;
}

/** Call **before** writing to HighLevel, so that the webhook the write causes is never counted. */
export async function registerOwnWrite(
  db: PrismaClient | Tx,
  write: OwnWrite,
  at: Date = new Date(),
): Promise<void> {
  const value = write.field === "status" ? write.value.toLowerCase() : write.value;
  await db.goHighLevelOwnWrite.create({ data: { ...write, value, writtenAt: at } });
}

/** Whether this change is one of ours coming back. */
export async function isOwnWrite(
  db: PrismaClient | Tx,
  change: GoHighLevelChange & { locationId: string; objectId: string; occurredAt: Date },
): Promise<boolean> {
  const judged = judgedFields(change.eventType);
  const written = [
    ...(judged.stage && change.pipelineStageId
      ? [{ field: "stage", value: change.pipelineStageId }]
      : []),
    ...(judged.status && change.status ? [{ field: "status", value: change.status }] : []),
  ];
  if (written.length === 0) return false;
  const at = change.occurredAt.getTime();
  const count = await db.goHighLevelOwnWrite.count({
    where: {
      locationId: change.locationId,
      opportunityId: change.objectId,
      writtenAt: {
        gte: new Date(at - OWN_WRITE_AFTER_MS),
        lte: new Date(at + OWN_WRITE_BEFORE_MS),
      },
      OR: written,
    },
  });
  return count > 0;
}

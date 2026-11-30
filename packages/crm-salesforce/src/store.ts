import { isReservedEmail } from "@repo/core";
import type { Prisma, PrismaClient, SalesforceChangeEvent } from "@repo/db";
import {
  type ChangeEvent,
  isGap,
  isSalesforceEntity,
  namesNoRecord,
  type RecordFields,
  salesforceDedupeKey,
} from "./events.ts";

/**
 * Stored changes and their links to leads (docs/adr/0014-salesforce-cdc.md, decisions 2 and 3). Every
 * function takes the caller's transaction, which should hold `lockSalesforceOrg`: a link and the changes
 * waiting for it must not be written past each other.
 */
type Tx = Prisma.TransactionClient;

/** `pg_advisory_xact_lock` on the org; released at commit or rollback. */
export async function lockSalesforceOrg(tx: Tx, orgId: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`salesforce:${orgId}`}, 0))`;
}

export type LinkEntity = "Lead" | "Contact" | "Opportunity";
export type LinkMethod = "email" | "converted_lead" | "manual";

export type EmailLinkOutcome =
  | "linked"
  | "email_not_reserved"
  | "no_lead_with_email"
  | "email_matches_several_sites";

/**
 * Link a record to a lead, then everything that follows from it: its stored changes, and for a Lead record
 * the contact and opportunity its conversion named. A record that already has a link keeps it. Returns the
 * record IDs that got a link now.
 */
export async function linkSalesforceRecord(
  tx: Tx,
  input: {
    orgId: string;
    recordId: string;
    entityName: LinkEntity;
    leadId: string;
    matchedBy: LinkMethod;
  },
): Promise<string[]> {
  const { orgId, recordId, leadId } = input;
  const { count } = await tx.salesforceRecordLink.createMany({
    data: [input],
    skipDuplicates: true,
  });
  if (count === 0) return [];
  await tx.salesforceChangeEvent.updateMany({
    where: { orgId, recordId, leadId: null },
    data: { leadId },
  });
  const linked = [recordId];
  if (input.entityName !== "Lead") return linked;
  // The conversion may have been stored before the link was known.
  const changes = await tx.salesforceChangeEvent.findMany({
    where: { orgId, recordId, entityName: "Lead" },
    orderBy: [{ commitTimestamp: "asc" }, { id: "asc" }],
    select: { fields: true, rereadResult: true },
  });
  for (const change of changes) {
    for (const fields of [change.fields, change.rereadResult]) {
      if (fields)
        linked.push(...(await followConversion(tx, orgId, fields as RecordFields, leadId)));
    }
  }
  return linked;
}

/** A converted lead's contact and opportunity belong to the same lead of ours. */
async function followConversion(
  tx: Tx,
  orgId: string,
  fields: RecordFields,
  leadId: string,
): Promise<string[]> {
  const targets = [
    ["Contact", fields.ConvertedContactId],
    ["Opportunity", fields.ConvertedOpportunityId],
  ] as const;
  const linked: string[] = [];
  for (const [entityName, recordId] of targets) {
    if (!recordId) continue;
    linked.push(
      ...(await linkSalesforceRecord(tx, {
        orgId,
        recordId,
        entityName,
        leadId,
        matchedBy: "converted_lead",
      })),
    );
  }
  return linked;
}

/**
 * Match a Salesforce lead's address to a stored lead: reserved domains only, never a purged lead, and only
 * when every match is of one site. The oldest submission gets the link, as for HubSpot contacts. The address
 * isn't stored.
 */
export async function linkByEmail(
  tx: Tx,
  input: { orgId: string; recordId: string; email: string },
): Promise<{ outcome: EmailLinkOutcome; linked: string[] }> {
  const email = input.email.trim().toLowerCase();
  if (!isReservedEmail(email)) return { outcome: "email_not_reserved", linked: [] };
  const leads = await tx.lead.findMany({
    where: { email, piiPurgedAt: null },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    select: { id: true, siteId: true },
  });
  const [oldest] = leads;
  if (!oldest) return { outcome: "no_lead_with_email", linked: [] };
  if (new Set(leads.flatMap((lead) => lead.siteId ?? [])).size > 1) {
    return { outcome: "email_matches_several_sites", linked: [] };
  }
  const linked = await linkSalesforceRecord(tx, {
    orgId: input.orgId,
    recordId: input.recordId,
    entityName: "Lead",
    leadId: oldest.id,
    matchedBy: "email",
  });
  return { outcome: "linked", linked };
}

/** Link a Lead record by what is now known about it: its address, then what its conversion named. */
export async function applyLeadKnowledge(
  tx: Tx,
  orgId: string,
  recordId: string,
  known: { fields: RecordFields; email: string | null },
): Promise<string[]> {
  const where = { orgId_recordId: { orgId, recordId } };
  const linked: string[] = [];
  if (known.email && !(await tx.salesforceRecordLink.findUnique({ where }))) {
    linked.push(...(await linkByEmail(tx, { orgId, recordId, email: known.email })).linked);
  }
  const link = await tx.salesforceRecordLink.findUnique({ where });
  if (link) linked.push(...(await followConversion(tx, orgId, known.fields, link.leadId)));
  return linked;
}

export interface StoredChanges {
  /** The rows this delivery added. A repeat adds none. */
  created: SalesforceChangeEvent[];
  /** Record IDs that got a link while storing. */
  linked: string[];
}

/**
 * One change event → one row per record, once (ON CONFLICT DO NOTHING on the dedupe key), plus the links it
 * makes possible. An object other than Lead and Opportunity is not stored.
 */
export async function storeChangeEvent(
  tx: Tx,
  orgId: string,
  event: ChangeEvent,
  replayId: Uint8Array,
): Promise<StoredChanges> {
  const { header, fields, email } = event;
  if (!isSalesforceEntity(header.entityName)) return { created: [], linked: [] };
  const recordIds = [...new Set(header.recordIds)];
  const links = await tx.salesforceRecordLink.findMany({
    where: { orgId, recordId: { in: recordIds } },
  });
  const created = await tx.salesforceChangeEvent.createManyAndReturn({
    data: recordIds.map((recordId) => ({
      dedupeKey: salesforceDedupeKey(orgId, header, recordId),
      orgId,
      entityName: header.entityName,
      recordId,
      changeType: header.changeType,
      changeOrigin: header.changeOrigin,
      transactionKey: header.transactionKey,
      sequenceNumber: header.sequenceNumber,
      commitTimestamp: new Date(header.commitTimestamp),
      commitNumber: header.commitNumber == null ? null : BigInt(header.commitNumber),
      commitUser: header.commitUser,
      changedFields: header.changedFields,
      nulledFields: header.nulledFields,
      fields: { ...fields },
      replayId: new Uint8Array(replayId),
      leadId: links.find((link) => link.recordId === recordId)?.leadId ?? null,
      rereadStatus: namesNoRecord(recordId)
        ? "resync_needed"
        : isGap(header.changeType)
          ? "pending"
          : null,
    })),
    skipDuplicates: true,
  });
  const linked: string[] = [];
  if (header.entityName === "Lead") {
    for (const row of created) {
      if (row.rereadStatus) continue;
      linked.push(...(await applyLeadKnowledge(tx, orgId, row.recordId, { fields, email })));
    }
  }
  // A new link is also set on the rows just made.
  const rows =
    linked.length === 0
      ? created
      : await tx.salesforceChangeEvent.findMany({
          where: { id: { in: created.map((row) => row.id) } },
          orderBy: { id: "asc" },
        });
  return { created: rows, linked };
}

export interface ReplayCursor {
  replayId: Uint8Array | null;
  /** The last time Salesforce refused a stored ID: changes may have been lost then. */
  refusedAt: Date | null;
}

export async function readReplayCursor(
  prisma: PrismaClient | Tx,
  orgId: string,
  topic: string,
): Promise<ReplayCursor | null> {
  return prisma.salesforceReplayCursor.findUnique({
    where: { orgId_topic: { orgId, topic } },
    select: { replayId: true, refusedAt: true },
  });
}

export async function saveReplayCursor(
  tx: Tx,
  orgId: string,
  topic: string,
  replayId: Uint8Array,
): Promise<void> {
  const stored = new Uint8Array(replayId);
  await tx.salesforceReplayCursor.upsert({
    where: { orgId_topic: { orgId, topic } },
    create: { orgId, topic, replayId: stored },
    update: { replayId: stored },
  });
}

/** Drop a refused replay ID, and keep when: what fell out of the retention window can't be known here. */
export async function markReplayRefused(
  prisma: PrismaClient,
  orgId: string,
  topic: string,
  at: Date,
): Promise<void> {
  await prisma.salesforceReplayCursor.update({
    where: { orgId_topic: { orgId, topic } },
    data: { replayId: null, refusedAt: at },
  });
}

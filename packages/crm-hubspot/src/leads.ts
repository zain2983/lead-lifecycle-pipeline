import { isReservedEmail } from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import type { HubSpotClient } from "./api.ts";
import { getContactById } from "./contact-read.ts";

/**
 * The `Lead` rows that HubSpot contacts make or unmake (PLAN Phases 3.3 and 3.4).
 *
 * Both paths take the same per-contact advisory lock inside their transaction, so a privacy deletion and
 * a late lead upsert for the same contact can't interleave: whichever runs second sees the other's
 * committed rows. Without it, an upsert that read the contact just before the deletion could insert the
 * PII after the purge found nothing to purge.
 */

type Tx = Prisma.TransactionClient;

/** `pg_advisory_xact_lock` on (portal, contact); released at commit or rollback. */
export async function lockHubSpotContact(tx: Tx, portalId: bigint, contactId: bigint) {
  const name = `hubspot-contact:${portalId}:${contactId}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${name}, 0))`;
}

export interface PurgeResult {
  leadId: string;
  /** True if an earlier deletion event already purged it (a retry, or two deletion events). */
  alreadyPurged: boolean;
}

/**
 * `contact.privacyDeletion`: remove the contact's text everywhere this database holds it. DB-only and
 * idempotent, so it runs inside the webhook transaction. Returns null when no Lead matches (the contact
 * never became one). Logs nothing itself: the caller logs IDs only.
 *
 * - Later web-form submissions with the same email for this portal, which can't carry the contact ID (one
 *   lead per contact), are purged with it.
 * - `lead`: every PII column becomes NULL and `pii_purged_at` is set. The row stays, with its IDs,
 *   timestamps, disposition and links, so reconciliation still counts it.
 * - `agent_run.output` and `.error`, `approval.diff` and `.comment`: the agent's evidence quotes the lead's
 *   text. IDs, statuses, timings and the disposition stay. An approval the worker hasn't resumed yet becomes
 *   a rejection by `privacy-purge`, so nothing is written for a deleted contact and Sim's run still ends.
 * - pg-boss job outputs, including the copy a dead-letter job keeps (`source_output`): they hold error
 *   text from outside services. A job's data holds IDs only and is kept.
 *
 * Writers of the agent tables take the same lock and check `pii_purged_at` (@repo/agent-runtime/store). Not
 * covered, because they aren't in this database: Sim's own execution logs and paused-run snapshots.
 */
export async function purgeLeadPii(
  tx: Tx,
  portalId: bigint,
  contactId: bigint,
): Promise<PurgeResult | null> {
  await lockHubSpotContact(tx, portalId, contactId);
  await purgeJobOutputs(tx, portalId, contactId);
  const lead = await tx.lead.findUnique({
    where: {
      hubspotPortalId_hubspotContactId: { hubspotPortalId: portalId, hubspotContactId: contactId },
    },
    select: { id: true, email: true, piiPurgedAt: true },
  });
  if (!lead) return null;
  await purgeAgentRecords(tx, lead.id);
  await purgeUpsertJobOutputs(tx, lead.id);
  if (lead.piiPurgedAt) return { leadId: lead.id, alreadyPurged: true };
  if (lead.email) await purgeUnstampedSiblings(tx, portalId, lead.email);
  await purgeLeadColumns(tx, lead.id);
  return { leadId: lead.id, alreadyPurged: false };
}

async function purgeLeadColumns(tx: Tx, leadId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE lead SET email = NULL, first_name = NULL, last_name = NULL, phone = NULL,
      company_name = NULL, job_title = NULL, message = NULL, submission = NULL,
      pii_purged_at = now(), updated_at = now()
    WHERE id = ${leadId}::uuid`;
}

/** Web-form leads of this portal and email that never got the contact ID: the same person's text. */
async function purgeUnstampedSiblings(tx: Tx, portalId: bigint, email: string): Promise<void> {
  const siblings = await tx.lead.findMany({
    where: {
      source: "web_form",
      email,
      hubspotTargetPortalId: portalId,
      hubspotContactId: null,
      piiPurgedAt: null,
    },
    select: { id: true },
  });
  for (const sibling of siblings) {
    await purgeLeadColumns(tx, sibling.id);
    await purgeUpsertJobOutputs(tx, sibling.id);
  }
}

/** A `hubspot-upsert` job is keyed by its lead, made before any contact ID exists. */
async function purgeUpsertJobOutputs(tx: Tx, leadId: string): Promise<void> {
  if (!(await pgBossPresent(tx))) return;
  await tx.$executeRaw`
    UPDATE pgboss.job SET output = NULL, source_output = NULL
    WHERE data->>'leadId' = ${leadId} AND (output IS NOT NULL OR source_output IS NOT NULL)`;
}

async function pgBossPresent(tx: Tx): Promise<boolean> {
  const [found] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('pgboss.job') IS NOT NULL AS present`;
  return found?.present === true;
}

async function purgeAgentRecords(tx: Tx, leadId: string): Promise<void> {
  // An operator's words about a correction (Phase 12) may quote the lead.
  await tx.$executeRaw`
    UPDATE correction_item SET result = result #- '{confirmation,note}', updated_at = now()
    WHERE result #> '{confirmation,note}' IS NOT NULL
      AND conversion_event_id IN (SELECT id FROM conversion_event WHERE lead_id = ${leadId}::uuid)`;
  await tx.$executeRaw`
    UPDATE agent_run SET output = NULL, error = NULL, updated_at = now()
    WHERE lead_id = ${leadId}::uuid AND (output IS NOT NULL OR error IS NOT NULL)`;
  await tx.$executeRaw`
    UPDATE approval SET decision = 'rejected', approver = 'privacy-purge', decided_at = now(),
      updated_at = now()
    WHERE resumed_at IS NULL AND approver IS DISTINCT FROM 'privacy-purge'
      AND agent_run_id IN (SELECT id FROM agent_run WHERE lead_id = ${leadId}::uuid)`;
  await tx.$executeRaw`
    UPDATE approval SET diff = '{"purged": true}'::jsonb, comment = NULL, updated_at = now()
    WHERE agent_run_id IN (SELECT id FROM agent_run WHERE lead_id = ${leadId}::uuid)`;
}

/** Skipped where pg-boss has never been migrated into the database. */
async function purgeJobOutputs(tx: Tx, portalId: bigint, contactId: bigint): Promise<void> {
  if (!(await pgBossPresent(tx))) return;
  await tx.$executeRaw`
    UPDATE pgboss.job SET output = NULL, source_output = NULL
    WHERE data->>'portalId' = ${portalId.toString()} AND data->>'contactId' = ${contactId.toString()}
      AND (output IS NOT NULL OR source_output IS NOT NULL)`;
}

export type LeadUpsertOutcome =
  | { outcome: "created"; leadId: string; syntheticKeyTaken?: boolean }
  | { outcome: "exists"; leadId: string; matchedBy?: "email" }
  | {
      outcome: "skipped";
      reason:
        | "contact_not_found"
        | "contact_merged"
        | "no_email"
        | "email_not_reserved"
        | "privacy_deleted";
      /** contact_merged: the record ID HubSpot answered with. */
      answeredContactId?: string;
    };

export interface LeadUpsertInput {
  portalId: bigint;
  contactId: bigint;
  /** The webhook event behind it; linked to the lead. */
  crmEventId?: bigint;
}

export interface LeadUpsertDeps {
  prisma: PrismaClient;
  /** A client acting for `portalId` (OAuth, see HubSpotTokenManager.clientFor). */
  hubspot: HubSpotClient;
  /**
   * Limits for the insert transaction, in ms. Prisma's defaults (5 s, 2 s to get a connection) are too
   * short for the local worker, about 0.4 s a round trip from the hosted database.
   */
  transaction?: { timeout: number; maxWait: number };
}

/**
 * The Lead for a contact: read the contact (allow-listed properties), then insert a `hubspot_direct` Lead
 * if there is none. A web-form Lead waiting for this contact (same email, same target portal, no contact ID
 * yet) is stamped with it instead, so an `object.creation` that arrives before the form's own upsert job
 * doesn't make a second Lead. The oldest such submission gets the ID. This runs in the worker's `triage` job, not in the webhook: the
 * webhook payload has no email, and the receiver never calls HubSpot inline (a change to PLAN 3.3).
 *
 * - An existing Lead for the contact is left alone (`exists`): a web-form lead's submission wins over
 *   HubSpot's copy, and a purged lead is never refilled.
 * - Skipped, never stored, and not retried: a contact HubSpot no longer has (404), one merged into
 *   another record, one without an email, and one whose email isn't on a reserved domain (synthetic data
 *   only; the database would refuse it anyway). Also a contact with a stored privacy deletion.
 * - A HubSpot error or no answer throws, so the job is retried. The read happens outside the
 *   transaction; nothing is held open across a network call.
 */
export async function upsertHubSpotDirectLead(
  deps: LeadUpsertDeps,
  input: LeadUpsertInput,
): Promise<LeadUpsertOutcome> {
  const { prisma } = deps;
  const where = {
    hubspotPortalId_hubspotContactId: {
      hubspotPortalId: input.portalId,
      hubspotContactId: input.contactId,
    },
  };
  const existing = await prisma.lead.findUnique({ where, select: { id: true } });
  if (existing) {
    await linkEvent(prisma, input.crmEventId, existing.id);
    return { outcome: "exists", leadId: existing.id };
  }

  const contact = await getContactById(deps.hubspot, input.contactId);
  if (!contact) return { outcome: "skipped", reason: "contact_not_found" };
  if (contact.id !== input.contactId.toString()) {
    return { outcome: "skipped", reason: "contact_merged", answeredContactId: contact.id };
  }
  const email = contact.properties.email?.trim().toLowerCase();
  if (!email) return { outcome: "skipped", reason: "no_email" };
  if (!isReservedEmail(email)) return { outcome: "skipped", reason: "email_not_reserved" };

  return prisma.$transaction(async (tx) => {
    await lockHubSpotContact(tx, input.portalId, input.contactId);
    const deleted = await tx.crmEvent.findFirst({
      where: {
        portalId: input.portalId,
        objectId: input.contactId,
        subscriptionType: "contact.privacyDeletion",
      },
      select: { id: true },
    });
    if (deleted) return { outcome: "skipped", reason: "privacy_deleted" } as const;
    const again = await tx.lead.findUnique({ where, select: { id: true } });
    if (again) {
      await linkEvent(tx, input.crmEventId, again.id);
      return { outcome: "exists", leadId: again.id } as const;
    }

    const submitted = await tx.lead.findFirst({
      where: {
        source: "web_form",
        email,
        hubspotTargetPortalId: input.portalId,
        hubspotContactId: null,
        piiPurgedAt: null,
      },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    if (submitted) {
      await tx.lead.update({
        where: { id: submitted.id },
        data: { hubspotPortalId: input.portalId, hubspotContactId: input.contactId },
      });
      await linkEvent(tx, input.crmEventId, submitted.id);
      return { outcome: "exists", leadId: submitted.id, matchedBy: "email" } as const;
    }

    // `synthetic_key` is unique per portal (a re-seed into a renewed test account keeps its keys). Two
    // contacts of one portal can still carry the same key; the first keeps it.
    const fixtureKey = contact.properties.fixture_key?.trim() || null;
    const keyTaken = fixtureKey
      ? (await tx.lead.count({
          where: { hubspotPortalId: input.portalId, syntheticKey: fixtureKey },
        })) > 0
      : false;
    const p = contact.properties;
    const lead = await tx.lead.create({
      data: {
        source: "hubspot_direct",
        email,
        firstName: p.firstname,
        lastName: p.lastname,
        phone: p.phone,
        companyName: p.company,
        jobTitle: p.jobtitle,
        message: p.message,
        // No site, so no site clock: HubSpot's creation time, stamped in UTC.
        submittedAt: contact.createdAt,
        submittedTimeZone: "UTC",
        submittedAtLocal: contact.createdAt.toISOString().replace("Z", "+00:00"),
        hubspotPortalId: input.portalId,
        hubspotContactId: input.contactId,
        syntheticKey: keyTaken ? null : fixtureKey,
      },
      select: { id: true },
    });
    await linkEvent(tx, input.crmEventId, lead.id);
    return {
      outcome: "created",
      leadId: lead.id,
      ...(keyTaken ? { syntheticKeyTaken: true } : {}),
    } as const;
  }, deps.transaction);
}

async function linkEvent(db: Tx | PrismaClient, crmEventId: bigint | undefined, leadId: string) {
  if (crmEventId === undefined) return;
  await db.crmEvent.updateMany({ where: { id: crmEventId, leadId: null }, data: { leadId } });
}

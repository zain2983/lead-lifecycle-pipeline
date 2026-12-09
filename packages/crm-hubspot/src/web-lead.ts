import { adIdentifiersAllowed } from "@repo/core";
import type { PrismaClient } from "@repo/db";
import type { HubSpotClient } from "./api.ts";
import { upsertContactsByEmail } from "./contacts.ts";
import { lockHubSpotContact, purgeLeadPii } from "./leads.ts";

/**
 * A web-form Lead's contact in HubSpot (PLAN Phase 9.4): upsert it by email, then stamp the contact ID on the
 * Lead **in the same job**. Without the stamp, the `object.creation` webhook that follows would make a second
 * Lead (the triage upsert also matches by email, for the case where it arrives first).
 *
 * Both the web form's inline try and the `hubspot-upsert` queue run this. It is safe to repeat and to run
 * twice at once: the upsert is keyed by email, a stamped Lead is left alone, and the stamp takes the same
 * per-contact lock as the triage upsert and the privacy purge.
 *
 * Only values the Lead has are sent, so an empty field never clears one HubSpot holds. A HubSpot error or no
 * answer throws (the queue retries); the thrown text has email addresses removed, because it is stored as the
 * job's output.
 */

export type WebLeadUpsertOutcome =
  | {
      outcome: "stamped";
      leadId: string;
      contactId: string;
      contact: "created" | "updated" | "unchanged";
    }
  | { outcome: "already_stamped"; leadId: string; contactId: string }
  /** The contact belongs to an earlier Lead (a repeat submission): one Lead per contact. */
  | {
      outcome: "contact_held_by_other_lead";
      leadId: string;
      contactId: string;
      holderLeadId: string;
    }
  | {
      outcome: "skipped";
      leadId: string;
      reason: "lead_not_found" | "no_target_portal" | "privacy_deleted";
    };

export interface WebLeadUpsertDeps {
  prisma: PrismaClient;
  /** A client acting for one portal (OAuth). */
  clientFor: (portalId: bigint) => HubSpotClient;
  transaction?: { timeout: number; maxWait: number };
}

const EMAIL = /[^\s"'<>:,\\]+@[^\s"'<>,\\]+/g;

export class WebLeadUpsertError extends Error {
  override name = "WebLeadUpsertError";
  constructor(
    readonly result: "failed" | "unknown",
    detail: string,
    /** From HubSpot's `Retry-After`: the least the queue's retry waits. */
    readonly retryAfterMs?: number,
  ) {
    super(`HubSpot upsert ${result}: ${detail.replace(EMAIL, "[email]")}`);
  }
}

/** The click and session values a submission (or, to fill gaps, its session) holds, as contact properties. */
const FROM_SUBMISSION = {
  click_gclid: "gclid",
  click_gbraid: "gbraid",
  click_wbraid: "wbraid",
  click_fbclid: "fbclid",
  click_fbc: "fbc",
  click_fbp: "fbp",
  click_msclkid: "msclkid",
  click_ttclid: "ttclid",
} as const;

export async function upsertWebFormLead(
  deps: WebLeadUpsertDeps,
  leadId: string,
): Promise<WebLeadUpsertOutcome> {
  const { prisma } = deps;
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    include: { consentRecords: { orderBy: [{ recordedAt: "desc" }, { id: "desc" }], take: 1 } },
  });
  if (!lead) return { outcome: "skipped", leadId, reason: "lead_not_found" };
  if (lead.piiPurgedAt || !lead.email)
    return { outcome: "skipped", leadId, reason: "privacy_deleted" };
  if (lead.hubspotContactId !== null) {
    return { outcome: "already_stamped", leadId, contactId: lead.hubspotContactId.toString() };
  }
  const portalId = lead.hubspotTargetPortalId;
  if (portalId === null) return { outcome: "skipped", leadId, reason: "no_target_portal" };

  const session = lead.sessionId
    ? await prisma.attributionSession.findUnique({ where: { id: lead.sessionId } })
    : null;
  const submission = (lead.submission ?? {}) as Record<string, unknown>;
  const consent = lead.consentRecords[0];
  const properties: Record<string, string> = {};
  const set = (name: string, value: unknown) => {
    if (typeof value === "string" && value !== "") properties[name] = value;
  };
  set("firstname", lead.firstName);
  set("lastname", lead.lastName);
  set("phone", lead.phone);
  set("company", lead.companyName);
  set("message", lead.message);
  set("attribution_session_id", lead.sessionId);
  // The session may still hold identifiers from before a refusal. They are written only if consent allowed
  // them at the form, and nothing the visit recorded since has refused (ADR 0010, decision 2).
  const latest = lead.sessionId
    ? await prisma.consentRecord.findFirst({
        where: { OR: [{ leadId }, { sessionId: lead.sessionId }] },
        orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
      })
    : consent;
  if (consent && adIdentifiersAllowed(consent) && latest && adIdentifiersAllowed(latest)) {
    for (const [property, field] of Object.entries(FROM_SUBMISSION)) {
      set(property, submission[field] || session?.[field]);
    }
  }
  if (consent) {
    set("consent_ad_user_data", consent.adUserData);
    set("consent_ad_personalization", consent.adPersonalization);
    set("consent_gpc", String(consent.gpc));
  }

  const summary = await upsertContactsByEmail(deps.clientFor(portalId), [
    { email: lead.email, properties },
  ]);
  const result = summary.results[0];
  if (!result || result.action === "failed" || result.action === "unknown" || !result.id) {
    throw new WebLeadUpsertError(
      result?.action === "unknown" ? "unknown" : "failed",
      result?.error ?? "HubSpot returned no record ID",
      result?.retryAfterMs,
    );
  }
  const contactId = BigInt(result.id);
  const action = result.action;

  return prisma.$transaction(async (tx) => {
    await lockHubSpotContact(tx, portalId, contactId);
    const current = await tx.lead.findUniqueOrThrow({
      where: { id: leadId },
      select: { hubspotContactId: true, piiPurgedAt: true },
    });
    if (current.piiPurgedAt)
      return { outcome: "skipped", leadId, reason: "privacy_deleted" } as const;
    if (current.hubspotContactId !== null) {
      return {
        outcome: "already_stamped",
        leadId,
        contactId: current.hubspotContactId.toString(),
      } as const;
    }
    const holder = await tx.lead.findUnique({
      where: {
        hubspotPortalId_hubspotContactId: {
          hubspotPortalId: portalId,
          hubspotContactId: contactId,
        },
      },
      select: { id: true },
    });
    if (holder) {
      return {
        outcome: "contact_held_by_other_lead",
        leadId,
        contactId: contactId.toString(),
        holderLeadId: holder.id,
      } as const;
    }
    await tx.lead.update({
      where: { id: leadId },
      data: { hubspotPortalId: portalId, hubspotContactId: contactId },
    });
    // A deletion that arrived before this stamp found no Lead to purge: do it now.
    const deleted = await tx.crmEvent.findFirst({
      where: { portalId, objectId: contactId, subscriptionType: "contact.privacyDeletion" },
      select: { id: true },
    });
    if (deleted) {
      await purgeLeadPii(tx, portalId, contactId);
      return { outcome: "skipped", leadId, reason: "privacy_deleted" } as const;
    }
    return {
      outcome: "stamped",
      leadId,
      contactId: contactId.toString(),
      contact: action,
    } as const;
  }, deps.transaction);
}

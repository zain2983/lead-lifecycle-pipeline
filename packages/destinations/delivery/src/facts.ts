import {
  type AdDestinationName,
  type ClickIds,
  type ConsentValue,
  clickIdsFromUrl,
  NO_CONSENT_RECORD,
  type RoutingConsent,
  resolveClickIds,
  type SiteVertical,
} from "@repo/core";
import type { ConversionContact } from "@repo/crm-hubspot";
import type { AttributionSession, PrismaClient } from "@repo/db";

/** When the conversion's click happened, for reporting by click date: the first platform that knows. */
export const reportedClickAt = ({ clickAt }: LeadFacts): Date | null =>
  clickAt.google ?? clickAt.meta ?? clickAt.microsoft ?? clickAt.tiktok;

/**
 * What routing and the payloads need to know about one lead, read at the moment it is needed: consent is
 * the latest record at or before sending (ADR 0005, R3), and click IDs come from the form submission, then
 * the CRM record, then the session, then the stored landing URL (R1).
 */
export interface LeadFacts {
  clickIds: ClickIds;
  /** When each platform's click happened, only where it is known. */
  clickAt: Record<AdDestinationName, Date | null>;
  /** The latest it can have happened: the submission (or the CRM record's creation). */
  clickNotAfter: Date;
  /** When the `fbclid` was first seen, for making `fbc`. */
  fbclidSeenAt: Date;
  fbp: string | null;
  consent: RoutingConsent;
  userAgent: string | null;
  landingUrl: string | null;
}

export interface FactsLead {
  id: string;
  sessionId: string | null;
  submission: unknown;
  submittedAt: Date;
}

/** `fb.<n>.<creation ms>.<fbclid>`. */
function fbcTime(fbc: string | undefined): Date | null {
  const ms = Number(/^fb\.\d+\.(\d{12,14})\./.exec(fbc ?? "")?.[1]);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function submissionClickIds(submission: unknown): ClickIds {
  return typeof submission === "object" && submission !== null
    ? resolveClickIds(submission as Record<string, string>)
    : {};
}

function crmClickIds(contact: ConversionContact | null): ClickIds {
  const p = contact?.properties;
  return resolveClickIds({
    gclid: p?.click_gclid,
    gbraid: p?.click_gbraid,
    wbraid: p?.click_wbraid,
    fbclid: p?.click_fbclid,
    fbc: p?.click_fbc,
    msclkid: p?.click_msclkid,
    ttclid: p?.click_ttclid,
  });
}

function sessionClickIds(session: AttributionSession | null): ClickIds {
  return resolveClickIds({
    gclid: session?.gclid,
    gbraid: session?.gbraid,
    wbraid: session?.wbraid,
    fbclid: session?.fbclid,
    fbc: session?.fbc,
    msclkid: session?.msclkid,
    ttclid: session?.ttclid,
  });
}

/** What these reads need: the client, or a transaction on it. */
export type FactsDb = Pick<PrismaClient, "attributionSession" | "consentRecord">;

export async function consentAt(
  prisma: FactsDb,
  lead: Pick<FactsLead, "id" | "sessionId">,
  at: Date,
): Promise<RoutingConsent> {
  const record = await prisma.consentRecord.findFirst({
    where: {
      OR: [{ leadId: lead.id }, ...(lead.sessionId ? [{ sessionId: lead.sessionId }] : [])],
      recordedAt: { lte: at },
    },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
  });
  if (!record) return NO_CONSENT_RECORD;
  return {
    adUserData: record.adUserData as ConsentValue,
    adPersonalization: record.adPersonalization as ConsentValue,
    gpc: record.gpc,
  };
}

export async function leadFacts(
  prisma: FactsDb,
  lead: FactsLead,
  contact: ConversionContact | null,
  now: Date,
): Promise<LeadFacts> {
  const session = lead.sessionId
    ? await prisma.attributionSession.findUnique({ where: { id: lead.sessionId } })
    : null;
  const fromSession = sessionClickIds(session);
  const fromUrl = clickIdsFromUrl(session?.landingUrl);
  const clickIds = resolveClickIds(
    submissionClickIds(lead.submission),
    crmClickIds(contact),
    fromSession,
    fromUrl,
  );
  // The session saw a platform's click only if it holds the same click ID.
  const seenBySession = (
    ...names: ("gclid" | "gbraid" | "wbraid" | "fbclid" | "fbc" | "msclkid" | "ttclid")[]
  ) =>
    names.some((name) => clickIds[name] && (fromSession[name] ?? fromUrl[name]) === clickIds[name])
      ? (session?.firstSeenAt ?? null)
      : null;
  // One platform's timestamp says nothing about the other's click.
  const clickAt = {
    google: seenBySession("gclid", "gbraid", "wbraid"),
    meta: fbcTime(clickIds.fbc) ?? seenBySession("fbclid", "fbc"),
    microsoft: seenBySession("msclkid"),
    tiktok: seenBySession("ttclid"),
  };
  return {
    clickIds,
    clickAt,
    clickNotAfter: lead.submittedAt,
    fbclidSeenAt: clickAt.meta ?? lead.submittedAt,
    fbp: contact?.properties.click_fbp ?? session?.fbp ?? null,
    consent: await consentAt(prisma, lead, now),
    userAgent: session?.userAgent ?? null,
    landingUrl: session?.landingUrl ?? null,
  };
}

export interface RoutedSite {
  vertical: SiteVertical;
  sensitive: boolean;
  routingConfig: unknown;
}

/** `site.routing_config.destinations`, where set, lists what the site sends to. Unset: all. */
export function siteSendsTo(site: RoutedSite, destination: AdDestinationName): boolean {
  const listed = (site.routingConfig as { destinations?: unknown } | null)?.destinations;
  return Array.isArray(listed) ? listed.includes(destination) : true;
}

import {
  type ConversionContact,
  getConversionContact,
  HubSpotNotInstalledError,
} from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import type { DeliveryDeps } from "./deps.ts";

/**
 * The CRM record's click values, read from HubSpot **once per stage change** and kept on the conversion
 * (`conversion_event.crm_clicks`), so the sends to each destination don't each read the contact. Click values
 * only. A send later than `CRM_CLICKS_MAX_AGE_MS` after the read, or after `ops redeliver`, reads again. A
 * privacy deletion removes them (a database trigger).
 */
export const CRM_CLICKS_MAX_AGE_MS = 24 * 60 * 60_000;

const KEPT = [
  "click_gclid",
  "click_gbraid",
  "click_wbraid",
  "click_fbclid",
  "click_fbc",
  "click_fbp",
  "click_msclkid",
  "click_ttclid",
] as const;

export type CrmClicks = Pick<ConversionContact, "properties">;

interface Stored {
  readAt: string;
  /** Null: there was no contact to read. */
  properties: Partial<Record<(typeof KEPT)[number], string>> | null;
}

export async function storeCrmClicks(
  prisma: PrismaClient,
  conversionEventId: string,
  contact: CrmClicks | null,
  now: Date,
): Promise<void> {
  const properties = contact
    ? Object.fromEntries(
        KEPT.flatMap((name) => {
          const value = contact.properties[name];
          return value ? [[name, value]] : [];
        }),
      )
    : null;
  const crmClicks = { readAt: now.toISOString(), properties };
  // `updateMany`: a row that is gone is nothing to do.
  await prisma.conversionEvent.updateMany({
    where: { id: conversionEventId },
    data: { crmClicks },
  });
}

/** The conversion's stored values while they are fresh; otherwise one read, which is stored. */
export async function crmClicksFor(
  deps: DeliveryDeps,
  event: { id: string; crmClicks: unknown },
  lead: { hubspotPortalId: bigint | null; hubspotContactId: bigint | null },
  now: Date,
): Promise<CrmClicks | null> {
  const stored = event.crmClicks as Stored | null;
  if (stored && now.getTime() - Date.parse(stored.readAt) < CRM_CLICKS_MAX_AGE_MS) {
    return stored.properties === null
      ? null
      : { properties: stored.properties as CrmClicks["properties"] };
  }
  let contact: ConversionContact | null = null;
  if (lead.hubspotPortalId && lead.hubspotContactId) {
    try {
      contact = await getConversionContact(
        deps.clientFor(lead.hubspotPortalId),
        lead.hubspotContactId,
      );
    } catch (error) {
      if (!(error instanceof HubSpotNotInstalledError)) throw error;
    }
  }
  await storeCrmClicks(deps.prisma, event.id, contact, now);
  return contact;
}

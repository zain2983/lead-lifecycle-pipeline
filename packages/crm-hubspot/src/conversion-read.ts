import { z } from "zod";
import { HUBSPOT_API_VERSION, HubSpotApiError, type HubSpotClient } from "./api.ts";
import { HubSpotContractError } from "./contact-read.ts";

/**
 * What conversion delivery reads from HubSpot (data minimisation: click IDs, consent and the synthetic
 * markers from a contact; amount and contacts from a deal). No names, emails or phones: those stay in the
 * lead row, as hashes where they leave it.
 */
export const CONVERSION_CONTACT_PROPERTIES = [
  // Click IDs from the CRM record, which outrank the session's (ADR 0005, R1).
  "click_gclid",
  "click_gbraid",
  "click_wbraid",
  "click_fbclid",
  "click_fbc",
  "click_fbp",
  "click_msclkid",
  "click_ttclid",
  // The seeded consent state, used only for synthetic contacts (`fixture_key`).
  "consent_ad_user_data",
  "consent_ad_personalization",
  "consent_gpc",
  "fixture_key",
  // Marks a disposition set by the sales simulator's `--simulate-triage`.
  "triage_source",
] as const;

export type ConversionContactProperty = (typeof CONVERSION_CONTACT_PROPERTIES)[number];

export interface ConversionContact {
  properties: Record<ConversionContactProperty, string | null>;
  createdAt: Date;
}

const contactSchema = z.looseObject({
  properties: z.record(z.string(), z.string().nullable()),
  createdAt: z.string(),
});

const dealSchema = z.looseObject({
  id: z.string().regex(/^\d+$/),
  properties: z.record(z.string(), z.string().nullable()),
  associations: z
    .record(z.string(), z.looseObject({ results: z.array(z.looseObject({ id: z.string() })) }))
    .optional(),
});

async function read<T>(client: HubSpotClient, path: string, schema: z.ZodType<T>) {
  let body: unknown;
  try {
    ({ body } = await client.request({ method: "GET", path }));
  } catch (error) {
    if (error instanceof HubSpotApiError && error.status === 404) return null;
    throw error;
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)");
    // Field names only: the values may be personal data.
    throw new HubSpotContractError(`response has unexpected fields: ${fields.join(", ")}`);
  }
  return parsed.data;
}

/** Null when HubSpot answers 404. */
export async function getConversionContact(
  client: HubSpotClient,
  contactId: bigint,
): Promise<ConversionContact | null> {
  const names = CONVERSION_CONTACT_PROPERTIES.join(",");
  const contact = await read(
    client,
    `/crm/objects/${HUBSPOT_API_VERSION}/contacts/${contactId}?properties=${names}&archived=false`,
    contactSchema,
  );
  if (!contact) return null;
  const properties = {} as ConversionContact["properties"];
  for (const name of CONVERSION_CONTACT_PROPERTIES) {
    properties[name] = contact.properties[name] || null;
  }
  return { properties, createdAt: new Date(contact.createdAt) };
}

export interface ConversionDeal {
  amount: number | null;
  /**
   * The deal's own currency code (`deal_currency_code`), when HubSpot says one. A portal with only its home
   * currency may leave it unset. The amount is in this currency, not necessarily the one we send.
   */
  currency: string | null;
  /** The distinct contacts associated with the deal. */
  contactIds: bigint[];
}

/**
 * A deal webhook carries only the deal's ID, so the worker reads the deal and its associated contacts
 * (`GET /crm/objects/2026-09/0-3/{dealId}?associations=contacts`,
 * https://developers.hubspot.com/docs/api-reference/latest/crm/objects/deals/get-deal, read 2026-11-29).
 * UNVERIFIED (live check pending): the shape of `associations.contacts.results`; one contact can appear
 * once per association type, so IDs are de-duplicated. Null when HubSpot answers 404.
 */
export async function getConversionDeal(
  client: HubSpotClient,
  dealId: bigint,
): Promise<ConversionDeal | null> {
  const deal = await read(
    client,
    `/crm/objects/${HUBSPOT_API_VERSION}/0-3/${dealId}?properties=amount,deal_currency_code,dealstage&associations=contacts&archived=false`,
    dealSchema,
  );
  if (!deal) return null;
  const amount = deal.properties.amount;
  const ids = (deal.associations?.contacts?.results ?? [])
    .map((result) => result.id)
    .filter((id) => /^\d+$/.test(id));
  return {
    amount: amount && Number.isFinite(Number(amount)) ? Number(amount) : null,
    currency: deal.properties.deal_currency_code?.trim().toUpperCase() || null,
    contactIds: [...new Set(ids)].map((id) => BigInt(id)),
  };
}

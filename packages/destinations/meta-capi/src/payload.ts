import { type ConversionActionName, CURRENCY, platformEventName } from "@repo/core";

/**
 * One conversion as a Conversions API server event (docs/adr/0005-routing-policy.md, R4, R6, R7).
 *
 * - The website `Lead` is `action_source: website`, paired with the Pixel by `event_id` + `event_name`.
 * - A CRM stage is `action_source: system_generated`, without the Conversion Leads fields.
 * - Limited Data Use needs the client IP address; without one nothing is built.
 * - A sensitive site sends no user data except `fbc`, only neutral names, and no website event.
 *
 * Pages (read 2026-11-29):
 * https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/server-event
 * https://developers.facebook.com/documentation/ads-commerce/conversions-api/using-the-api
 */

export interface MetaConversion {
  /** Our event ID. For the website lead, the browser's UUID, exactly as the Pixel sent it. */
  eventId: string;
  action: ConversionActionName;
  sensitive: boolean;
  /** The form submission on the website, as opposed to a CRM stage. */
  websiteEvent: boolean;
  eventTime: Date;
  value: number | null;
  /** `data_processing_options: ["LDU"]` (Global Privacy Control). */
  limitedDataUse: boolean;
  user: MetaUser;
  /** The page the form was on. Website events only. */
  eventSourceUrl?: string | null;
}

export interface MetaUser {
  /** SHA-256 hex of the values normalised by Meta's rules (@repo/identity). Never plain text. */
  emailSha256?: readonly string[];
  phoneSha256?: readonly string[];
  fbc?: string | null;
  /** Used to make `fbc` when no cookie value was stored. */
  fbclid?: string | null;
  /** When the `fbclid` was first seen: the creation time inside a made `fbc`. */
  fbclidSeenAt?: Date | null;
  fbp?: string | null;
  clientUserAgent?: string | null;
  clientIpAddress?: string | null;
}

export interface MetaUserData {
  em?: string[];
  ph?: string[];
  fbc?: string;
  fbp?: string;
  client_user_agent?: string;
  client_ip_address?: string;
}

export interface MetaServerEvent {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "website" | "system_generated";
  event_source_url?: string;
  user_data: MetaUserData;
  custom_data?: { value: number; currency: string };
  data_processing_options?: ["LDU"];
  data_processing_options_country?: 0;
  data_processing_options_state?: 0;
}

export type MetaBuildResult =
  | { ok: true; event: MetaServerEvent }
  | { ok: false; problems: string[] };

const SHA256 = /^[0-9a-f]{64}$/;

/** Meta's `fbc` format, from the click ID as it came: its case is never changed. */
export function fbcFromFbclid(fbclid: string, seenAt: Date): string {
  return `fb.1.${seenAt.getTime()}.${fbclid}`;
}

export function buildMetaEvent(input: MetaConversion): MetaBuildResult {
  const problems: string[] = [];
  const { user, sensitive, websiteEvent } = input;
  if (!input.eventId) problems.push("event_id is empty");
  if (Number.isNaN(input.eventTime.getTime())) problems.push("event_time is not a time");
  if (websiteEvent && input.action !== "lead") problems.push("only the lead is a website event");
  if (websiteEvent && sensitive) problems.push("a sensitive site sends no website event");

  const fbc =
    user.fbc ||
    (user.fbclid && user.fbclidSeenAt ? fbcFromFbclid(user.fbclid, user.fbclidSeenAt) : undefined);

  const userData: MetaUserData = {};
  if (fbc) userData.fbc = fbc;
  if (sensitive) {
    // R6: `fbc` and nothing else, whatever the caller passed.
    if (!fbc) problems.push("a sensitive site's event needs fbc");
  } else {
    for (const [key, hashes] of [
      ["em", user.emailSha256],
      ["ph", user.phoneSha256],
    ] as const) {
      if (!hashes?.length) continue;
      if (hashes.every((hash) => SHA256.test(hash))) userData[key] = [...hashes];
      else problems.push(`${key} must be SHA-256 hex: an identifier is never sent in plain text`);
    }
    if (user.fbp) userData.fbp = user.fbp;
    if (websiteEvent && user.clientUserAgent) userData.client_user_agent = user.clientUserAgent;
    if (user.clientIpAddress) userData.client_ip_address = user.clientIpAddress;
    if (Object.keys(userData).length === 0) problems.push("user_data is empty");
  }
  if (websiteEvent && !sensitive) {
    if (!userData.client_user_agent) problems.push("a website event needs client_user_agent");
    if (!input.eventSourceUrl) problems.push("a website event needs event_source_url");
  }
  if (input.limitedDataUse && !userData.client_ip_address) {
    problems.push("Limited Data Use without a client IP address is not sent");
  }
  if (input.value !== null && !(Number.isFinite(input.value) && input.value >= 0)) {
    problems.push("value must be a non-negative number");
  }
  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    event: {
      event_name: platformEventName("meta", input.action, sensitive),
      event_time: Math.floor(input.eventTime.getTime() / 1000),
      event_id: input.eventId,
      action_source: websiteEvent ? "website" : "system_generated",
      ...(websiteEvent ? { event_source_url: input.eventSourceUrl as string } : {}),
      user_data: userData,
      ...(input.value === null ? {} : { custom_data: { value: input.value, currency: CURRENCY } }),
      // Country and state 0: Meta locates the visitor from the IP address.
      ...(input.limitedDataUse
        ? {
            data_processing_options: ["LDU"],
            data_processing_options_country: 0,
            data_processing_options_state: 0,
          }
        : {}),
    },
  };
}

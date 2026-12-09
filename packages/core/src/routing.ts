import type { ConversionActionName } from "./events.ts";
import { MEASUREMENT } from "./measurement.ts";

/**
 * The routing policy of docs/adr/0005-routing-policy.md, docs/adr/0016-microsoft-ads-and-tiktok.md for
 * Microsoft and TikTok, and the measurement guard of docs/adr/0021-measurement-plan.md: per destination, whether a conversion event is
 * sent, withheld (a policy outcome, with one reason code) or has to wait. Pure: every fact is passed in, so
 * the same facts always give the same decision. Every decision carries the rule version that made it.
 *
 * Any change to a rule here is a new version.
 */
export const ROUTING_RULE_VERSION = "routing-5";

export const AD_DESTINATIONS = ["google", "meta", "microsoft", "tiktok"] as const;
export type AdDestinationName = (typeof AD_DESTINATIONS)[number];

export type ConsentValue = "granted" | "denied" | "unspecified";

/** The click IDs that decide a destination (R2). */
export const CLICK_ID_NAMES = [
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "fbc",
  "msclkid",
  "ttclid",
] as const;
export type ClickIdName = (typeof CLICK_ID_NAMES)[number];
export type ClickIds = Partial<Record<ClickIdName, string>>;

const OWN_CLICK_IDS: Record<AdDestinationName, readonly ClickIdName[]> = {
  google: ["gclid", "gbraid", "wbraid"],
  meta: ["fbc", "fbclid"],
  microsoft: ["msclkid"],
  tiktok: ["ttclid"],
};

const clean = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** The click IDs in a landing URL's query. Values keep their case (`fbclid` is case sensitive). */
export function clickIdsFromUrl(url: string | null | undefined): ClickIds {
  if (!url || !URL.canParse(url)) return {};
  const params = new URL(url).searchParams;
  const found: ClickIds = {};
  for (const name of CLICK_ID_NAMES) {
    const value = clean(params.get(name));
    if (value) found[name] = value;
  }
  return found;
}

/**
 * R1: each click ID is read in order from the form or CRM record, then the session, then the stored landing
 * URL. A later source only fills gaps.
 */
export function resolveClickIds(
  ...sources: readonly (Partial<Record<ClickIdName, string | null | undefined>> | undefined)[]
): ClickIds {
  const resolved: ClickIds = {};
  for (const source of sources) {
    for (const name of CLICK_ID_NAMES) {
      const value = clean(source?.[name]);
      if (value && !resolved[name]) resolved[name] = value;
    }
  }
  return resolved;
}

export interface RoutingConsent {
  adUserData: ConsentValue;
  adPersonalization: ConsentValue;
  gpc: boolean;
}

/**
 * Whether ad identifiers (click IDs, `fbc`, `fbp`) from a visit or a form may be kept: only with `ad_storage`
 * granted, and never with a Global Privacy Control signal (ADR 0010, decision 2).
 */
export const adIdentifiersAllowed = (consent: { adStorage: string; gpc: boolean }): boolean =>
  consent.adStorage === "granted" && !consent.gpc;

/**
 * Whether the visitor said no: advertising refused, or Global Privacy Control. A click ID missing from such a
 * lead was not kept on purpose (R11). No answer is not a refusal: an unwired banner must still show as a loss.
 */
export const adIdentifiersRefused = (consent: { adStorage: string; gpc: boolean }): boolean =>
  consent.adStorage === "denied" || consent.gpc;

/** No consent record counts as unspecified (R3). */
export const NO_CONSENT_RECORD: RoutingConsent = {
  adUserData: "unspecified",
  adPersonalization: "unspecified",
  gpc: false,
};

/**
 * R6: whether a sensitive site's click-ID-only offline imports go to Google
 * (`site.routing_config.sensitiveGoogleOffline`). Anything but `click_id_only`, unset included, is `off`.
 */
export type SensitiveGoogleOffline = "click_id_only" | "off";

export function sensitiveGoogleOffline(routingConfig: unknown): SensitiveGoogleOffline {
  const value = (routingConfig as { sensitiveGoogleOffline?: unknown } | null | undefined)
    ?.sensitiveGoogleOffline;
  return value === "click_id_only" ? value : "off";
}

/** The same switch for Microsoft (`site.routing_config.sensitiveMicrosoftOffline`, ADR 0016). */
export function sensitiveMicrosoftOffline(routingConfig: unknown): SensitiveGoogleOffline {
  const value = (routingConfig as { sensitiveMicrosoftOffline?: unknown } | null | undefined)
    ?.sensitiveMicrosoftOffline;
  return value === "click_id_only" ? value : "off";
}

/**
 * R10: whether a ledger row says its conversion has reached the destination, may have, or is on its way: what
 * makes another one of the same person's a repeat, and what `ops trace` counts as "appears".
 */
export function hasReachedDestination(row: { state: string; reason: string | null }): boolean {
  if (["accepted", "partial", "duplicate", "unknown"].includes(row.state)) return true;
  // A send claimed, or accepted for processing (delivery/ledger.ts).
  return row.state === "pending" && (row.reason === "sending" || row.reason === "processing");
}

export interface RoutingFacts {
  site: { sensitive: boolean; routingConfig?: unknown };
  action: ConversionActionName;
  /** False when the site, or this destination's account, isn't set up to receive this event. */
  destinationConfigured: boolean;
  /** An event that happened on the website (the form `lead`), as opposed to a CRM stage. */
  websiteEvent: boolean;
  /**
   * R10: another website `lead` of the same person on this site has reached this destination, or an earlier
   * one still may. Unset: not a repeat.
   */
  repeatSubmission?: boolean;
  eventTime: Date;
  now: Date;
  clickIds: ClickIds;
  /** R11: the form's click IDs were not kept, because advertising was refused or GPC was on. */
  clickIdsNotKept?: boolean;
  /** When the click happened, only where it is actually known (a session, an `fbc`). */
  clickAt?: Date | null;
  /** The latest the click can have happened (the form submission), used only where that is safe. */
  clickNotAfter?: Date | null;
  consent: RoutingConsent;
  /** Whether the client IP address of the visit is available. The pipeline stores none. */
  hasClientIp: boolean;
}

export type WithholdReason =
  | "destination_not_configured"
  | "click_ids_not_kept"
  | "no_click_id"
  | "no_own_click_id"
  | "sensitive_website_event"
  | "sensitive_google_offline_off"
  | "sensitive_microsoft_offline_off"
  | "crm_stage_unsupported"
  | "measurement_not_sent"
  | "repeat_submission"
  | "consent_denied"
  | "consent_unspecified"
  | "gpc_no_location"
  | "gpc_opt_out"
  | "too_old"
  | "click_expired"
  | "event_before_click";

export type WaitReason = "click_too_recent" | "event_in_future";

export type RouteDecision = { destination: AdDestinationName; ruleVersion: string } & (
  | {
      outcome: "send";
      /** Meta: send with `data_processing_options: ["LDU"]`. */
      limitedDataUse: boolean;
      /** What goes out; GPC turns `adPersonalization` to denied (R4) and nothing is ever upgraded. */
      consent: { adUserData: ConsentValue; adPersonalization: ConsentValue };
    }
  | { outcome: "withhold"; reason: WithholdReason }
  | { outcome: "wait"; reason: WaitReason; until: Date }
);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Meta refuses a whole request holding an event older than this. */
export const META_MAX_EVENT_AGE_MS = 7 * DAY;
/** Google keeps click IDs 90 days, and the demo's offline actions use a 90-day window. */
export const GOOGLE_CLICK_WINDOW_MS = 90 * DAY;
export const GOOGLE_MIN_CLICK_AGE_MS = 6 * HOUR;
/** Microsoft refuses a conversion older than this, and a goal's window is at most as long (ADR 0016). */
export const MICROSOFT_CLICK_WINDOW_MS = 90 * DAY;
export const MICROSOFT_MIN_CLICK_AGE_MS = 5 * HOUR;
/** Ours: no maximum age was found for TikTok (ADR 0016). */
export const TIKTOK_MAX_EVENT_AGE_MS = 7 * DAY;

export function routeToDestination(
  destination: AdDestinationName,
  facts: RoutingFacts,
): RouteDecision {
  const base = { destination, ruleVersion: ROUTING_RULE_VERSION };
  const withhold = (reason: WithholdReason): RouteDecision => ({
    ...base,
    outcome: "withhold",
    reason,
  });
  const wait = (reason: WaitReason, until: Date): RouteDecision => ({
    ...base,
    outcome: "wait",
    reason,
    until,
  });

  // The first rule that withholds gives the reason (ADR 0005, "Order of evaluation").
  if (!facts.destinationConfigured) return withhold("destination_not_configured");

  if (!OWN_CLICK_IDS[destination].some((name) => clean(facts.clickIds[name]))) {
    if (facts.clickIdsNotKept) return withhold("click_ids_not_kept");
    const anyClick = CLICK_ID_NAMES.some((name) => clean(facts.clickIds[name]));
    return withhold(anyClick ? "no_own_click_id" : "no_click_id");
  }

  if (
    (destination === "meta" || destination === "tiktok") &&
    facts.site.sensitive &&
    facts.websiteEvent
  ) {
    return withhold("sensitive_website_event");
  }

  if (
    destination === "google" &&
    facts.site.sensitive &&
    sensitiveGoogleOffline(facts.site.routingConfig) === "off"
  ) {
    return withhold("sensitive_google_offline_off");
  }

  if (
    destination === "microsoft" &&
    facts.site.sensitive &&
    sensitiveMicrosoftOffline(facts.site.routingConfig) === "off"
  ) {
    return withhold("sensitive_microsoft_offline_off");
  }

  // TikTok takes `ttclid` on web events only, and the website lead is the one web event (ADR 0016).
  if (destination === "tiktok" && !facts.websiteEvent) return withhold("crm_stage_unsupported");

  // The measurement plan says this destination is never sent this action (ADR 0021). It comes after the
  // rules above so that a more specific reason is the one recorded.
  if (!MEASUREMENT[destination][facts.action].sent) return withhold("measurement_not_sent");

  if (facts.repeatSubmission) return withhold("repeat_submission");

  const { adUserData, adPersonalization, gpc } = facts.consent;
  if (adUserData === "denied") return withhold("consent_denied");
  if (adUserData !== "granted") return withhold("consent_unspecified");

  // R4. A sensitive site never sends an IP address (R6), so its LDU events are always withheld.
  const limitedDataUse = destination === "meta" && gpc;
  if (limitedDataUse && (!facts.hasClientIp || facts.site.sensitive)) {
    return withhold("gpc_no_location");
  }

  // No Microsoft field carries an opt-out; TikTok's needs an IP address, which isn't stored (ADR 0016).
  if (gpc && destination === "microsoft") return withhold("gpc_opt_out");
  if (gpc && destination === "tiktok") return withhold("gpc_no_location");

  const now = facts.now.getTime();
  const eventTime = facts.eventTime.getTime();
  if (destination === "meta") {
    if (now - eventTime > META_MAX_EVENT_AGE_MS) return withhold("too_old");
  } else if (destination === "tiktok") {
    if (now - eventTime > TIKTOK_MAX_EVENT_AGE_MS) return withhold("too_old");
  } else {
    const window = destination === "google" ? GOOGLE_CLICK_WINDOW_MS : MICROSOFT_CLICK_WINDOW_MS;
    const minAge = destination === "google" ? GOOGLE_MIN_CLICK_AGE_MS : MICROSOFT_MIN_CLICK_AGE_MS;
    if (destination === "microsoft" && now - eventTime > window) return withhold("too_old");
    const clickAt = facts.clickAt?.getTime();
    // An upper bound that is already too old proves the click is; one that is recent may only delay.
    const latest = clickAt ?? facts.clickNotAfter?.getTime();
    if (latest !== undefined && (now - latest > window || eventTime - latest > window)) {
      return withhold("click_expired");
    }
    if (clickAt !== undefined && eventTime < clickAt) return withhold("event_before_click");
    if (latest !== undefined && now - latest < minAge) {
      return wait("click_too_recent", new Date(latest + minAge));
    }
  }
  // An event time is never rewritten to pass a check.
  if (eventTime > now) return wait("event_in_future", facts.eventTime);

  return {
    ...base,
    outcome: "send",
    limitedDataUse,
    consent: {
      adUserData,
      adPersonalization: destination === "google" && gpc ? "denied" : adPersonalization,
    },
  };
}

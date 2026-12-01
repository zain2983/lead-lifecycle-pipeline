/**
 * The contract between the browser and the server: parameter names, hidden-field names and limits. The same
 * names are used in landing URLs, in the form's hidden fields and in the JSON `/api/collect` and `/api/lead`
 * receive. Pure data, so the server imports it too.
 */

/** Ad click IDs read from a landing URL. Values are copied exactly: their case is never changed. */
export const CLICK_PARAMS = ["gclid", "gbraid", "wbraid", "fbclid", "msclkid", "ttclid"] as const;
export type ClickParam = (typeof CLICK_PARAMS)[number];

export const UTM_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
] as const;
export type UtmParam = (typeof UTM_PARAMS)[number];

/** Meta's own first-party cookies. Read only: this library never writes or rewrites them. */
export const META_COOKIES = ["fbc", "fbp"] as const;

export const CONSENT_FIELDS = [
  "consent_ad_storage",
  "consent_analytics_storage",
  "consent_ad_user_data",
  "consent_ad_personalization",
  "consent_gpc",
  "banner_version",
] as const;

/** Every hidden field the library adds to a form marked `data-llp-form`, in this order. */
export const HIDDEN_FIELDS = [
  ...CLICK_PARAMS,
  ...META_COOKIES,
  ...UTM_PARAMS,
  "session_id",
  "landing_url",
  "page_url",
  ...CONSENT_FIELDS,
  "event_id",
] as const;
export type HiddenField = (typeof HIDDEN_FIELDS)[number];

/** The cross-domain linker's session parameter. */
export const SESSION_PARAM = "llp_sid";

/**
 * A longer value is dropped, never cut: half a click ID matches no click, and looks like a real one
 * (docs/qa/install-checklist.md, long URLs).
 */
export const MAX_PARAM_LENGTH = 1000;
export const MAX_URL_LENGTH = 2048;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

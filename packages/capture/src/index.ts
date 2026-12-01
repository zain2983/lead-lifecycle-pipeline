// Browser capture (PLAN Phase 9.1). The banner is a separate entry (`@repo/capture/banner`), so a server
// that imports the field names never loads it.
export {
  type Attribution,
  cleanUrl,
  mergeAttribution,
  parseStored,
  readAttribution,
} from "./attribution.ts";
export { cookieString, newEventId, readCookie } from "./browser.ts";
export { type Capture, type CaptureOptions, createCapture, type LeadAccepted } from "./capture.ts";
export {
  type ConsentChoice,
  type ConsentSignals,
  type ConsentSnapshot,
  type ConsentValue,
  consentSignals,
  consentSnapshot,
} from "./consent.ts";
export { CONSENT_WAIT_MS, type DataLayer, type DataLayerEvent, gtagOn } from "./data-layer.ts";
export {
  decodeEmbedValue,
  embedValues,
  encodeEmbedValue,
  hiddenAttribute,
  TYPEFORM_EMBED_TYPES,
} from "./embed.ts";
export {
  CLICK_PARAMS,
  type ClickParam,
  CONSENT_FIELDS,
  HIDDEN_FIELDS,
  type HiddenField,
  MAX_PARAM_LENGTH,
  MAX_URL_LENGTH,
  META_COOKIES,
  SESSION_PARAM,
  UTM_PARAMS,
  type UtmParam,
  UUID_PATTERN,
} from "./fields.ts";
export { decorateUrl, isLinked, linkedSession } from "./linker.ts";

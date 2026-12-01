// GoHighLevel (HighLevel) webhooks: signature check, event schemas, stage mapping, stored events and links,
// record reads and token refresh (docs/adr/0018-gohighlevel.md). Offline: nothing here has been run against
// HighLevel.
export { GoHighLevelError } from "./errors.ts";
export {
  CONTACT_EVENT_TYPES,
  EVENT_TYPES,
  type GoHighLevelEventType,
  type GoHighLevelWebhook,
  gohighlevelDedupeKey,
  ID_PATTERN,
  isOpportunityEvent,
  OPPORTUNITY_EVENT_TYPES,
  type OpportunityEventType,
  type ParsedWebhook,
  parseWebhook,
} from "./events.ts";
export {
  GOHIGHLEVEL_MAPPING_VERSION,
  type GoHighLevelChange,
  type GoHighLevelConfig,
  type GoHighLevelConfigInput,
  type GoHighLevelMappingOutcome,
  gohighlevelConfig,
  gohighlevelRecorder,
  gohighlevelStage,
  judgedFields,
  mapGoHighLevelChange,
  WON_STATUS,
} from "./mapping.ts";
export {
  createGoHighLevelTokens,
  GOHIGHLEVEL_API_VERSION,
  GOHIGHLEVEL_TOKEN_URL,
  type GoHighLevelTokens,
  gohighlevelTokenAad,
  installGoHighLevel,
  type OAuthOptions,
} from "./oauth.ts";
export {
  createGoHighLevelReader,
  GOHIGHLEVEL_API_BASE_URL,
  GOHIGHLEVEL_RATE_LIMIT,
  type GoHighLevelReader,
  type ReaderOptions,
} from "./reader.ts";
export {
  checkFreshness,
  type FreshnessCheck,
  MAX_AGE_MS,
  MAX_FUTURE_SKEW_MS,
  parsePublicKey,
  SIGNATURE_HEADER,
  type SignatureCheck,
  SignatureKeyError,
  verifySignature,
} from "./signature.ts";
export {
  type EmailLinkOutcome,
  isOwnWrite,
  type LinkMethod,
  linkContactByEmail,
  lockGoHighLevelContact,
  OWN_WRITE_AFTER_MS,
  OWN_WRITE_BEFORE_MS,
  type OwnWrite,
  registerOwnWrite,
  type StoredEvent,
  storeGoHighLevelEvent,
} from "./store.ts";
export {
  type EncryptedRefreshToken,
  type GoHighLevelTokenStore,
  prismaGoHighLevelTokenStore,
  type StoredGoHighLevelToken,
  type TokenRefreshFailure,
  type TokenRefreshRecord,
} from "./token-store.ts";

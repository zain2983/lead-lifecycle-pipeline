// HubSpot OAuth (install and refresh), webhook verification, token crypto, signed replay, the REST
// client (service key or OAuth), property setup, contact upsert and read, and the conversion map with the reads behind it.
export {
  type ClientStats,
  HUBSPOT_API_BASE_URL,
  HUBSPOT_API_VERSION,
  HubSpotApiError,
  type HubSpotAuth,
  HubSpotClient,
  type HubSpotClientOptions,
  HubSpotOutcomeUnknownError,
  type HubSpotRequest,
  type HubSpotResponse,
} from "./api.ts";
export {
  CONTACT_READ_PROPERTIES,
  type ContactReadProperty,
  getContactById,
  type HubSpotContact,
  HubSpotContractError,
} from "./contact-read.ts";
export {
  BATCH_LIMIT,
  type ContactAction,
  type ContactInput,
  type ContactResult,
  diffContact,
  type UpsertOptions,
  type UpsertSummary,
  upsertContactsByEmail,
} from "./contacts.ts";
export {
  CLOSED_WON_STAGE,
  type ConversionRecorderName,
  type CrmChange,
  type MappingContext,
  type MappingOutcome,
  mapCrmChange,
  PERSON_CHANGE_SOURCES,
  SIMULATED_TRIAGE,
  salesRecorder,
  TRIAGE_SOURCE_PROPERTY,
} from "./conversion-mapping.ts";
export {
  CONVERSION_CONTACT_PROPERTIES,
  type ConversionContact,
  type ConversionContactProperty,
  type ConversionDeal,
  getConversionContact,
  getConversionDeal,
} from "./conversion-read.ts";
export { crmEventDedupeKey } from "./crm-event-key.ts";
export { classifyHubSpotError, classifyHubSpotResponse } from "./errors.ts";
export {
  type LeadUpsertDeps,
  type LeadUpsertInput,
  type LeadUpsertOutcome,
  lockHubSpotContact,
  type PurgeResult,
  purgeLeadPii,
  upsertHubSpotDirectLead,
} from "./leads.ts";
export {
  DEFAULT_RATE_LIMIT,
  HubSpotRateLimitedError,
  HubSpotRateLimiter,
  MAX_BLOCKED_WAIT_MS,
  type RateLimit,
} from "./limiter.ts";
export {
  type AuthorizeUrlInput,
  buildAuthorizeUrl,
  type ExchangeCodeInput,
  exchangeAuthorizationCode,
  HUBSPOT_AUTHORIZE_URL,
  HUBSPOT_REQUIRED_SCOPES,
  HUBSPOT_TOKEN_URL,
  HubSpotOAuthError,
  type HubSpotTokens,
  oauthErrorCodes,
  type RefreshedAccessToken,
  type RefreshTokenInput,
  refreshAccessToken,
} from "./oauth.ts";
export { PING_PATH, type PingResult, pingAccount } from "./ping.ts";
export {
  CONSENT_VALUES,
  CONTACT_PROPERTIES,
  diffProperty,
  type EnsureOptions,
  ensureContactProperties,
  OBJECT_TYPE,
  PROPERTY_GROUP,
  type PropertyDefinition,
  type PropertyOption,
  type SetupAction,
  type SetupResult,
  TRIAGE_DISPOSITION_VALUES,
} from "./properties.ts";
export {
  ACCOUNTS,
  type Account,
  contactPropertiesFor,
  HUBSPOT_DEFAULT_PROPERTIES,
  leadsFor,
  parseAccounts,
  SEED_NEVER_WRITES,
  seedInputs,
} from "./seed.ts";
export {
  MAX_TIMESTAMP_SKEW_MS,
  normalizeSignedUri,
  REQUEST_TIMESTAMP_HEADER,
  SIGNATURE_V3_HEADER,
  type SignatureV3Failure,
  type SignatureV3Input,
  type SignatureV3Result,
  signatureV3,
  signedUriFor,
  type VerifySignatureV3Input,
  verifySignatureV3,
} from "./signature.ts";
export {
  decryptSecret,
  type EncryptedSecret,
  encryptSecret,
  parseEncryptionKey,
  refreshTokenAad,
  TokenCryptoError,
} from "./token-crypto.ts";
export {
  DEFAULT_SAFETY_MARGIN_MS,
  HubSpotNotInstalledError,
  HubSpotTokenManager,
  type TokenManagerOptions,
} from "./token-manager.ts";
export {
  type InstallSource,
  type OAuthTokenStore,
  prismaOAuthTokenStore,
  type RefreshFailure,
  type RefreshRecord,
  type StoredOAuthToken,
} from "./token-store.ts";
export {
  upsertWebFormLead,
  type WebLeadUpsertDeps,
  WebLeadUpsertError,
  type WebLeadUpsertOutcome,
} from "./web-lead.ts";
export {
  type HubSpotWebhookEvent,
  type ParseWebhookBatchResult,
  parseWebhookBatch,
  webhookBatchSchema,
  webhookEventSchema,
} from "./webhook-events.ts";

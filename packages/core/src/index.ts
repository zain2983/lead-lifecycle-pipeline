// loadRootEnvFile lives at @repo/core/dotenv: it walks the filesystem, so app bundles must not import it.
export {
  type ConfirmationKind,
  type CorrectionAction,
  DISPOSITION_MAP,
  DISPOSITION_RULE_VERSION,
  DISPOSITIONS,
  type Disposition,
  type DispositionDecision,
  decideDisposition,
} from "./dispositions.ts";
export { type Env, EnvError, type EnvGroup, envGroups, loadEnv } from "./env.ts";
export { ERROR_CLASSES, type ErrorClass, isRetryable, RETRY_POLICY } from "./errors.ts";
export {
  CONVERSION_ACTIONS,
  type ConversionActionName,
  type ConversionActionSpec,
  type ConversionEventIdentity,
  conversionEventId,
} from "./events.ts";
export { deterministicJobId, ID_NAMESPACE, uuidV5 } from "./ids.ts";
export {
  type ActionMeasurement,
  type AttributionWindow,
  type Counting,
  MEASUREMENT,
  MEASUREMENT_VERSION,
  PLATFORM_MEASUREMENT,
  type PlatformMeasurement,
  type PlatformSource,
  type ValueRule,
  type VolumeGuidance,
} from "./measurement.ts";
export { errorText, logLine, redact, redactText } from "./redact.ts";
export { isReservedEmail, RESERVED_EMAIL } from "./reserved.ts";
export { MAX_RETRY_AFTER_MS, retryAfterMs, retryAfterOf } from "./retry-after.ts";
export {
  AD_DESTINATIONS,
  type AdDestinationName,
  adIdentifiersAllowed,
  adIdentifiersRefused,
  CLICK_ID_NAMES,
  type ClickIdName,
  type ClickIds,
  type ConsentValue,
  clickIdsFromUrl,
  GOOGLE_CLICK_WINDOW_MS,
  GOOGLE_MIN_CLICK_AGE_MS,
  hasReachedDestination,
  META_MAX_EVENT_AGE_MS,
  MICROSOFT_CLICK_WINDOW_MS,
  MICROSOFT_MIN_CLICK_AGE_MS,
  NO_CONSENT_RECORD,
  ROUTING_RULE_VERSION,
  type RouteDecision,
  type RoutingConsent,
  type RoutingFacts,
  resolveClickIds,
  routeToDestination,
  type SensitiveGoogleOffline,
  sensitiveGoogleOffline,
  sensitiveMicrosoftOffline,
  TIKTOK_MAX_EVENT_AGE_MS,
  type WaitReason,
  type WithholdReason,
} from "./routing.ts";
export {
  CURRENCY,
  conversionValue,
  googleActionNames,
  platformEventName,
  SIGNAL_VERSION,
  type SiteVertical,
} from "./signals.ts";
export { type SalesStage, stageConversion } from "./stages.ts";

// The Microsoft Advertising destination: offline conversions and their adjustments, the client and
// redaction. The in-process fake used by tests is at `@repo/dest-microsoft-ads/testing`.
export {
  MICROSOFT_ADS_SCOPE,
  MICROSOFT_TOKEN_URL,
  MicrosoftAuthError,
  type MicrosoftOAuthConfig,
  type MicrosoftTokenSource,
  microsoftTokenSource,
} from "./auth.ts";
export {
  ADJUST_PATH,
  APPLY_PATH,
  createMicrosoftAdsClient,
  MICROSOFT_API_BASE_URL,
  type MicrosoftAdsClient,
  type MicrosoftAdsConfig,
  type MicrosoftOutcome,
  type MicrosoftSendResult,
} from "./client.ts";
export {
  classifyMicrosoftError,
  describeMicrosoftError,
  type MicrosoftError,
  microsoftErrors,
} from "./errors.ts";
export {
  adjustmentRequestSchema,
  applyRequestSchema,
  buildAdjustmentRequest,
  buildApplyRequest,
  MICROSOFT_MAX_AGE_MS,
  type MicrosoftAdjustment,
  type MicrosoftAdjustmentRequest,
  type MicrosoftApplyRequest,
  type MicrosoftBuild,
  type MicrosoftConversion,
  type MicrosoftRequest,
  microsoftGoalName,
  SYNTHETIC_MSCLKID_PREFIX,
  sendRuleProblems,
} from "./payload.ts";
export { redactMicrosoftRequest, scrubMicrosoftResponse } from "./redact.ts";

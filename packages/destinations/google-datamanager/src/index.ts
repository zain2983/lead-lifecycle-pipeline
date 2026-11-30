// The Google Data Manager destination: the ingest request, local validation, the client, request status and
// redaction. The in-process fake used by tests is at `@repo/dest-google-datamanager/testing`.
export {
  type AccessTokenSource,
  GOOGLE_TOKEN_URL,
  GoogleAuthError,
  type GoogleOAuthConfig,
  refreshTokenSource,
} from "./auth.ts";
export {
  createDataManagerClient,
  DATA_MANAGER_BASE_URL,
  type DataManagerClient,
  type DataManagerConfig,
  type GoogleErrorClass,
  type IngestOutcome,
  type StatusOutcome,
} from "./client.ts";
export { classifyGoogleError, classifyGoogleProcessingReason } from "./errors.ts";
export {
  buildIngestRequest,
  type EventProblem,
  GOOGLE_MAX_EVENTS,
  type GoogleBuildResult,
  type GoogleConsent,
  type GoogleConversion,
  type GoogleDestinationConfig,
  type GoogleEvent,
  type GoogleIngestRequest,
  ingestRuleProblems,
  SYNTHETIC_GCLID_PREFIX,
} from "./payload.ts";
export { redactIngestRequest, scrubGoogleResponse } from "./redact.ts";
export {
  describeOutcome,
  FIRST_POLL_SECONDS,
  MAX_POLL_GAP_SECONDS,
  nextPollDelaySeconds,
  onlyTooRecentClick,
  POLL_BACKOFF,
  POLL_DEADLINE_SECONDS,
  type ReasonCount,
  type RequestOutcome,
  readRequestStatus,
  rowOutcomes,
  TOO_RECENT_CLICK,
} from "./status.ts";

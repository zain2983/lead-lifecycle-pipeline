// Conversion delivery: events from CRM changes, routing against the lead's facts, the ledger and the
// handlers of `conversion-record` and the destinations' queues.
export { type BackfillItem, type BackfillOptions, backfill } from "./backfill.ts";
export {
  type GoHighLevelInstall,
  gohighlevelFromEnv,
  googleFromEnv,
  metaFromEnv,
  microsoftFromEnv,
  parsePortalPairs,
  portalMappingFromEnv,
  salesforceFromEnv,
  tiktokFromEnv,
} from "./config.ts";
export { CRM_CLICKS_MAX_AGE_MS } from "./crm-clicks.ts";
export {
  CREDENTIAL_RECHECK_MS,
  DEFER_MS,
  type DeliveryResult,
  deliver,
  MAX_DEFERRALS,
  MAX_TOO_RECENT_SENDS,
  pollGoogle,
  QUEUE_OF,
  RetryableDeliveryError,
} from "./deliver.ts";
export type {
  DeliveryDeps,
  FollowUp,
  GoHighLevelDelivery,
  GoogleDelivery,
  MetaDelivery,
  MicrosoftDelivery,
  PortalMapping,
  SalesforceDelivery,
  TikTokDelivery,
} from "./deps.ts";
export { destinationRef, microsoftDestinationRef } from "./destination-ref.ts";
export { type RecordOutcome, recordConversion, syntheticLead } from "./events.ts";
export { type LeadFacts, leadFacts } from "./facts.ts";
export { type FanOut, type FanOutSource, fanOut } from "./fan-out.ts";
export { recordGoHighLevelConversion } from "./gohighlevel.ts";
export {
  type GoHighLevelIntakeDeps,
  type GoHighLevelIntakeResult,
  ingestGoHighLevelEvent,
} from "./gohighlevel-intake.ts";
export {
  conversionHandlers,
  createConversionHandler,
  createRecordHandler,
} from "./handlers.ts";
export {
  type DeliveryJobData,
  fanOutJob,
  type GoHighLevelChangeJobData,
  gohighlevelJobKey,
  parseDeliveryJob,
  pollJob,
  relativeStartAfter,
  type SalesforceChangeJobData,
  salesforceJobKey,
  sendJob,
} from "./jobs.ts";
export {
  CLAIM_EXPIRES_MS,
  createLedger,
  type Ledger,
  type ReopenOutcome,
  reopenRow,
} from "./ledger.ts";
export { type RedeliverItem, type RedeliverOptions, redeliver } from "./redeliver.ts";
export { recordSalesforceConversion } from "./salesforce.ts";
export { recordWebsiteLead, type WebsiteLeadEvent, type WebsiteLeadInput } from "./website.ts";

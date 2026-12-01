// Conversion delivery: events from CRM changes, routing against the lead's facts, the ledger and the
// handlers of the two conversion queues.
export { type BackfillItem, type BackfillOptions, backfill } from "./backfill.ts";
export {
  googleFromEnv,
  metaFromEnv,
  microsoftFromEnv,
  parsePortalPairs,
  portalMappingFromEnv,
  salesforceFromEnv,
  tiktokFromEnv,
} from "./config.ts";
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
export { conversionHandlers, createConversionHandler } from "./handlers.ts";
export {
  type DeliveryJobData,
  parseDeliveryJob,
  pollJob,
  type SalesforceChangeJobData,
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

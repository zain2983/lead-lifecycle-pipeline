// Conversion delivery: events from CRM changes, routing against the lead's facts, the ledger and the
// handlers of the two conversion queues.
export { googleFromEnv, metaFromEnv, parsePortalPairs, portalMappingFromEnv } from "./config.ts";
export {
  CREDENTIAL_RECHECK_MS,
  type DeliveryResult,
  deliver,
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
  PortalMapping,
} from "./deps.ts";
export { type RecordOutcome, recordConversion, syntheticLead } from "./events.ts";
export { conversionHandlers, createConversionHandler } from "./handlers.ts";
export { type DeliveryJobData, parseDeliveryJob, pollJob, sendJob } from "./jobs.ts";
export { CLAIM_EXPIRES_MS, createLedger, type Ledger } from "./ledger.ts";
export { recordWebsiteLead, type WebsiteLeadEvent, type WebsiteLeadInput } from "./website.ts";

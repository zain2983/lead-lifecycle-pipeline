// Salesforce Change Data Capture: event schemas and parser, stage mapping, and the interfaces of the
// subscription and the record re-read (docs/adr/0013-salesforce-cdc.md). No live client: nothing here has
// been run against Salesforce.
export {
  CHANGE_TYPES,
  type ChangeEvent,
  type ChangeEventHeader,
  type ChangeType,
  changeEventHeaderSchema,
  EMPTY_RECORD_ID,
  GAP_CHANGE_TYPES,
  isGap,
  isSalesforceEntity,
  namesNoRecord,
  OVERFLOW_CHANGE_TYPE,
  type ParsedRecord,
  parseChangeEvent,
  parseRecord,
  type RecordFields,
  SALESFORCE_ENTITIES,
  SalesforceContractError,
  type SalesforceEntity,
  salesforceDedupeKey,
} from "./events.ts";
export {
  changeOriginClient,
  DEFAULT_CONVERTED_LEAD_STATUS,
  DEFAULT_PERSON_CLIENT,
  DEFAULT_WON_STAGE,
  isOwnChange,
  mapSalesforceChange,
  SALESFORCE_MAPPING_VERSION,
  type SalesforceChange,
  type SalesforceConfig,
  type SalesforceConfigInput,
  type SalesforceMappingOutcome,
  salesforceConfig,
  salesforceRecorder,
  salesforceStage,
} from "./mapping.ts";
export {
  ALL_CHANGES_TOPIC,
  type ChangeBatch,
  type PubSubClient,
  type ReceivedChange,
  type ReplayFrom,
  ReplayIdInvalidError,
} from "./pubsub.ts";
export type { SalesforceRecordReader } from "./reread.ts";
export { type RereadDeps, type RereadSummary, rereadPending } from "./reread-pending.ts";
export {
  applyLeadKnowledge,
  type EmailLinkOutcome,
  type LinkEntity,
  type LinkMethod,
  linkByEmail,
  linkSalesforceRecord,
  lockSalesforceOrg,
  markReplayRefused,
  type ReplayCursor,
  readReplayCursor,
  type StoredChanges,
  saveReplayCursor,
  storeChangeEvent,
} from "./store.ts";

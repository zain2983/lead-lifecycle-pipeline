// The Meta Conversions API destination: payloads, the client and redaction. The in-process fake used by
// tests is at `@repo/dest-meta-capi/testing`.
export {
  classifyMetaError,
  createMetaClient,
  META_API_BASE_URL,
  META_API_VERSION,
  META_MAX_EVENTS,
  type MetaCapiConfig,
  type MetaClient,
  type MetaErrorClass,
  type MetaOutcome,
  type MetaRequestBody,
} from "./client.ts";
export {
  buildMetaEvent,
  fbcFromFbclid,
  type MetaBuildResult,
  type MetaConversion,
  type MetaServerEvent,
  type MetaUser,
  type MetaUserData,
} from "./payload.ts";
export { redactMetaRequest, scrubMetaResponse } from "./redact.ts";

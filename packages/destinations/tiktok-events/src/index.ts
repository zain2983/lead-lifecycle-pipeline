// The TikTok Events API destination: the website lead, the client and redaction. The in-process fake used by
// tests is at `@repo/dest-tiktok-events/testing`.
export {
  createTikTokClient,
  TIKTOK_API_BASE_URL,
  TIKTOK_DEDUP_WINDOW_MS,
  TIKTOK_MAX_EVENTS,
  TIKTOK_TRACK_PATH,
  type TikTokClient,
  type TikTokConfig,
  type TikTokOutcome,
  type TikTokRequestBody,
  type TikTokSendResult,
} from "./client.ts";
export { classifyTikTokError } from "./errors.ts";
export {
  buildTikTokEvent,
  SYNTHETIC_TTCLID_PREFIX,
  sendRuleProblems,
  type TikTokBuild,
  type TikTokConversion,
  type TikTokEvent,
  tiktokEventSchema,
} from "./payload.ts";
export { redactTikTokRequest, scrubTikTokResponse } from "./redact.ts";

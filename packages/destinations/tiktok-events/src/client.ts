import { type ErrorClass, retryAfterOf } from "@repo/core";
import { z } from "zod";
import { classifyTikTokError } from "./errors.ts";
import { sendRuleProblems, type TikTokEvent } from "./payload.ts";

/**
 * `POST /open_api/v1.3/event/track/`. `test_event_code` is on every request: there is no way to build a
 * client without one.
 *
 * The outcome is what TikTok answered, never a guess: no answer, or one without a `code`, is `unknown`. A
 * retry with the same `event_id` is safe for 48 hours, TikTok's deduplication window.
 */
export const TIKTOK_API_BASE_URL = "https://business-api.tiktok.com";
export const TIKTOK_TRACK_PATH = "/open_api/v1.3/event/track/";
export const TIKTOK_MAX_EVENTS = 1_000;
export const TIKTOK_DEDUP_WINDOW_MS = 48 * 60 * 60_000;

export interface TikTokConfig {
  pixelCode: string;
  accessToken: string;
  testEventCode: string;
  /** Override only to point at a local fake. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface TikTokRequestBody {
  event_source: "web";
  event_source_id: string;
  test_event_code: string;
  data: readonly TikTokEvent[];
}

const responseSchema = z.looseObject({
  code: z.number().int(),
  message: z.string().optional(),
  request_id: z.string().optional(),
});

export type TikTokOutcome = {
  /** What was sent. The access token is a header, never part of it. */
  request: TikTokRequestBody;
  httpStatus: number | null;
  /** TikTok's answer as it came: parsed JSON, else the text (truncated). Null when none came. */
  response: unknown;
  requestId: string | null;
  /** From the answer's `Retry-After`: the least a retry waits. */
  retryAfterMs?: number;
} & (
  | { status: "accepted" }
  | { status: "partial"; reason: string }
  | { status: "rejected"; errorClass: ErrorClass; reason: string }
  | { status: "unknown"; errorClass: ErrorClass; reason: string }
);

export type TikTokSendResult = TikTokOutcome | { status: "invalid"; problems: string[] };

export function createTikTokClient(config: TikTokConfig) {
  for (const name of ["pixelCode", "accessToken", "testEventCode"] as const) {
    if (!config[name]?.trim()) throw new TypeError(`TikTok client: ${name} is required`);
  }
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 15_000;
  const base = (config.baseUrl ?? TIKTOK_API_BASE_URL).replace(/\/+$/, "");
  const url = `${base}${TIKTOK_TRACK_PATH}`;

  return {
    url,
    async send(events: readonly TikTokEvent[]): Promise<TikTokSendResult> {
      if (events.length === 0 || events.length > TIKTOK_MAX_EVENTS) {
        throw new RangeError(`TikTok takes 1 to ${TIKTOK_MAX_EVENTS} events per request`);
      }
      const problems = sendRuleProblems(events);
      if (problems.length > 0) return { status: "invalid", problems };
      const request: TikTokRequestBody = {
        event_source: "web",
        event_source_id: config.pixelCode,
        test_event_code: config.testEventCode,
        data: events,
      };
      let httpStatus: number;
      let text: string;
      let wait: { retryAfterMs?: number };
      try {
        const answer = await send(url, {
          method: "POST",
          headers: { "content-type": "application/json", "access-token": config.accessToken },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(timeoutMs),
        });
        httpStatus = answer.status;
        wait = retryAfterOf(answer.headers);
        text = await answer.text();
      } catch (cause) {
        const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
        return {
          request,
          httpStatus: null,
          response: null,
          requestId: null,
          status: "unknown",
          errorClass: "transient",
          reason: timedOut ? `no response within ${timeoutMs} ms` : "no response",
        };
      }
      const clean = text.replaceAll(config.accessToken, "<redacted>").slice(0, 4096);
      let body: unknown = clean;
      try {
        body = JSON.parse(clean);
      } catch {
        // Kept as text.
      }
      const parsed = responseSchema.safeParse(body);
      const code = parsed.success ? parsed.data.code : null;
      const answered = {
        request,
        httpStatus,
        response: body,
        requestId: parsed.success ? (parsed.data.request_id ?? null) : null,
        ...wait,
      };
      const reason = [
        `HTTP ${httpStatus}`,
        code === null ? "no code" : `code ${code}`,
        parsed.success ? parsed.data.message : null,
      ]
        .filter(Boolean)
        .join(", ")
        .slice(0, 500);
      if (httpStatus >= 200 && httpStatus < 300) {
        if (code === 0) return { ...answered, status: "accepted" };
        if (code === 20001) return { ...answered, status: "partial", reason };
        if (code === null) {
          return { ...answered, status: "unknown", errorClass: "unclassified", reason };
        }
      }
      const errorClass = classifyTikTokError(httpStatus, code);
      // A fault on TikTok's side may have come after the event was stored.
      const unanswered = errorClass === "transient" && code !== 40202;
      return { ...answered, status: unanswered ? "unknown" : "rejected", errorClass, reason };
    },
  };
}

export type TikTokClient = ReturnType<typeof createTikTokClient>;

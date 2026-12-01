import { type ErrorClass, retryAfterOf } from "@repo/core";
import type { MicrosoftTokenSource } from "./auth.ts";
import {
  classifyMicrosoftError,
  describeMicrosoftError,
  microsoftErrors,
  responseSchema,
} from "./errors.ts";
import {
  type MicrosoftAdjustmentRequest,
  type MicrosoftApplyRequest,
  type MicrosoftRequest,
  sendRuleProblems,
} from "./payload.ts";

/**
 * `ApplyOfflineConversions` and `ApplyOfflineConversionAdjustments`, one row per request.
 *
 * `accepted` is a 200 with no `PartialErrors`: the request was taken, **not** a conversion attributed
 * (ADR 0016). No answer, or one that can't be read, is `unknown`. Sending the same conversion again is
 * ignored by Microsoft: it is the same click ID, goal name and time.
 */
export const MICROSOFT_API_BASE_URL = "https://campaign.api.bingads.microsoft.com";
export const APPLY_PATH = "/CampaignManagement/v13/OfflineConversions/Apply";
export const ADJUST_PATH = "/CampaignManagement/v13/OfflineConversionAdjustments/Apply";

export interface MicrosoftAdsConfig {
  customerId: string;
  customerAccountId: string;
  developerToken: string;
  tokens: MicrosoftTokenSource;
  /** Override only to point at a local fake. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type MicrosoftOutcome = {
  /** What was sent. No credential is part of it. */
  request: MicrosoftRequest;
  httpStatus: number | null;
  /** Microsoft's answer as it came: parsed JSON, else the text (truncated). Null when none came. */
  response: unknown;
  trackingId: string | null;
  /** From the answer's `Retry-After`: the least a retry waits. */
  retryAfterMs?: number;
} & (
  | { status: "accepted" }
  | { status: "rejected"; errorClass: ErrorClass; reason: string }
  | { status: "unknown"; errorClass: ErrorClass; reason: string }
);

export type MicrosoftSendResult = MicrosoftOutcome | { status: "invalid"; problems: string[] };

export function createMicrosoftAdsClient(config: MicrosoftAdsConfig) {
  for (const name of ["customerId", "customerAccountId"] as const) {
    if (!/^\d+$/.test(config[name] ?? "")) {
      throw new TypeError(`Microsoft Ads client: ${name} must be numeric`);
    }
  }
  if (!config.developerToken?.trim()) {
    throw new TypeError("Microsoft Ads client: developerToken is required");
  }
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 20_000;
  const base = (config.baseUrl ?? MICROSOFT_API_BASE_URL).replace(/\/+$/, "");

  async function call(path: string, request: MicrosoftRequest): Promise<MicrosoftSendResult> {
    const problems = sendRuleProblems(request);
    if (problems.length > 0) return { status: "invalid", problems };
    // One retry with a fresh token where the first one was refused: nothing was processed.
    for (let attempt = 0; ; attempt++) {
      // Throws `MicrosoftAuthError`: then the request never left.
      const token = await config.tokens.get();
      let httpStatus: number;
      let text: string;
      let wait: { retryAfterMs?: number };
      try {
        const answer = await send(`${base}${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            customeraccountid: config.customerAccountId,
            customerid: config.customerId,
            developertoken: config.developerToken,
          },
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
          trackingId: null,
          status: "unknown",
          errorClass: "transient",
          reason: timedOut ? `no response within ${timeoutMs} ms` : "no response",
        };
      }
      const clean = text
        .replaceAll(token, "<redacted>")
        .replaceAll(config.developerToken, "<redacted>")
        .slice(0, 8192);
      let body: unknown = clean;
      try {
        body = JSON.parse(clean);
      } catch {
        // Kept as text.
      }
      const expired =
        httpStatus === 401 || microsoftErrors(body).some((error) => error.Code === 109);
      if (expired && attempt === 0) {
        config.tokens.invalidate();
        continue;
      }
      const parsed = responseSchema.safeParse(body);
      const answered = {
        request,
        httpStatus,
        response: body,
        trackingId: parsed.success ? (parsed.data.TrackingId ?? null) : null,
        ...wait,
      };
      const errors = microsoftErrors(body);
      if (httpStatus >= 200 && httpStatus < 300 && errors.length === 0) {
        // The documented answer names `PartialErrors`; anything else says nothing about our row.
        if (parsed.success && parsed.data.PartialErrors !== undefined) {
          return { ...answered, status: "accepted" };
        }
        return {
          ...answered,
          status: "unknown",
          errorClass: "unclassified",
          reason: `HTTP ${httpStatus} without PartialErrors`,
        };
      }
      const errorClass = classifyMicrosoftError(httpStatus, body);
      const reason = describeMicrosoftError(httpStatus, body);
      // A server error that names nothing of ours may have come after the row was stored.
      const unanswered = httpStatus >= 500 && errorClass === "transient";
      return { ...answered, status: unanswered ? "unknown" : "rejected", errorClass, reason };
    }
  }

  return {
    url: base,
    apply: (request: MicrosoftApplyRequest) => call(APPLY_PATH, request),
    adjust: (request: MicrosoftAdjustmentRequest) => call(ADJUST_PATH, request),
  };
}

export type MicrosoftAdsClient = ReturnType<typeof createMicrosoftAdsClient>;

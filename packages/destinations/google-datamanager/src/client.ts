import type { AccessTokenSource } from "./auth.ts";
import {
  buildIngestRequest,
  type EventProblem,
  type GoogleConversion,
  type GoogleDestinationConfig,
  type GoogleIngestRequest,
  ingestRuleProblems,
} from "./payload.ts";
import { type RequestOutcome, readRequestStatus } from "./status.ts";

/**
 * The Data Manager API client. Outcomes are what Google answered, never a guess: a `200` to an ingest means
 * "accepted for processing" (`processing`, with a `requestId` to poll), and no answer to an ingest is
 * `unknown`. A retry of the same `transactionId` with the same values adjusts nothing.
 */
export const DATA_MANAGER_BASE_URL = "https://datamanager.googleapis.com";

export type GoogleErrorClass =
  | "bad_data"
  | "config"
  | "auth"
  | "rate_limited"
  | "transient"
  | "unclassified";

interface Answered {
  httpStatus: number | null;
  /** Google's answer as it came: parsed JSON, else text (truncated to 4 kB). Null when none came. */
  response: unknown;
}

export type IngestOutcome =
  /** Refused here, before anything was sent. */
  | { status: "invalid"; problems: EventProblem[] }
  | (Answered & { request: GoogleIngestRequest } & (
        | { status: "validated" }
        | { status: "processing"; requestId: string }
        | { status: "rejected"; errorClass: GoogleErrorClass; reason: string }
        | { status: "unknown"; errorClass: GoogleErrorClass; reason: string }
      ));

export type StatusOutcome = Answered &
  (
    | { status: "answered"; outcome: RequestOutcome }
    | { status: "error"; errorClass: GoogleErrorClass; reason: string }
  );

export interface DataManagerConfig {
  tokens: AccessTokenSource;
  /** Override only to point at a local fake. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}

export function classifyGoogleError(httpStatus: number): GoogleErrorClass {
  if (httpStatus === 400) return "bad_data";
  if (httpStatus === 401) return "auth";
  if (httpStatus === 403 || httpStatus === 404) return "config";
  if (httpStatus === 429) return "rate_limited";
  if (httpStatus >= 500) return "transient";
  return "unclassified";
}

function describeError(httpStatus: number, body: unknown): string {
  const error = (body as { error?: { status?: string; message?: string } } | null)?.error;
  return [`HTTP ${httpStatus}`, error?.status, error?.message?.slice(0, 300)]
    .filter(Boolean)
    .join(", ");
}

export function createDataManagerClient(config: DataManagerConfig) {
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 20_000;
  const base = (config.baseUrl ?? DATA_MANAGER_BASE_URL).replace(/\/+$/, "");

  /** One authenticated call; a 401 is retried once with a fresh token (it is refused unprocessed). */
  async function call(path: string, init: RequestInit): Promise<Answered | { failed: string }> {
    for (let attempt = 0; ; attempt++) {
      const token = await config.tokens.get();
      try {
        const answer = await send(`${base}${path}`, {
          ...init,
          headers: { ...init.headers, authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = (await answer.text()).replaceAll(token, "<redacted>").slice(0, 16_384);
        if (answer.status === 401 && attempt === 0) {
          config.tokens.invalidate();
          continue;
        }
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Kept as text.
        }
        return { httpStatus: answer.status, response: body };
      } catch (cause) {
        const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
        return { failed: timedOut ? `no response within ${timeoutMs} ms` : "no response" };
      }
    }
  }

  return {
    async ingest(
      destination: GoogleDestinationConfig,
      conversions: readonly GoogleConversion[],
      options: { validateOnly: boolean },
    ): Promise<IngestOutcome> {
      const refused = ingestRuleProblems(conversions);
      if (refused.length > 0) return { status: "invalid", problems: refused };
      const built = buildIngestRequest(destination, conversions, {
        validateOnly: options.validateOnly,
        now: config.now?.(),
      });
      if (!built.ok) return { status: "invalid", problems: built.problems };
      const { request } = built;
      const answer = await call("/v1/events:ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if ("failed" in answer) {
        return {
          request,
          httpStatus: null,
          response: null,
          status: "unknown",
          errorClass: "transient",
          reason: answer.failed,
        };
      }
      const httpStatus = answer.httpStatus as number;
      const sent = { request, ...answer };
      if (httpStatus >= 200 && httpStatus < 300) {
        if (options.validateOnly) return { ...sent, status: "validated" };
        const requestId = (answer.response as { requestId?: unknown } | null)?.requestId;
        if (typeof requestId === "string" && requestId) {
          return { ...sent, status: "processing", requestId };
        }
        return {
          ...sent,
          status: "unknown",
          errorClass: "unclassified",
          reason: `HTTP ${httpStatus} without a requestId`,
        };
      }
      const errorClass = classifyGoogleError(httpStatus);
      return {
        ...sent,
        status: httpStatus >= 500 ? "unknown" : "rejected",
        errorClass,
        reason: describeError(httpStatus, answer.response),
      };
    },

    async retrieveStatus(requestId: string): Promise<StatusOutcome> {
      const answer = await call(
        `/v1/requestStatus:retrieve?requestId=${encodeURIComponent(requestId)}`,
        { method: "GET" },
      );
      if ("failed" in answer) {
        return {
          httpStatus: null,
          response: null,
          status: "error",
          errorClass: "transient",
          reason: answer.failed,
        };
      }
      const httpStatus = answer.httpStatus as number;
      const outcome = httpStatus === 200 ? readRequestStatus(answer.response) : null;
      if (outcome) return { ...answer, status: "answered", outcome };
      return {
        ...answer,
        status: "error",
        errorClass: classifyGoogleError(httpStatus),
        reason: describeError(httpStatus, answer.response),
      };
    },
  };
}

export type DataManagerClient = ReturnType<typeof createDataManagerClient>;

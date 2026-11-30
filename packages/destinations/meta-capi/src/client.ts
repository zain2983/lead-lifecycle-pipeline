import type { MetaServerEvent } from "./payload.ts";

/**
 * `POST /{version}/{dataset}/events`. `test_event_code` is on every request: there is no way to build a
 * client without one. Test events are not a sandbox (they flow into Events Manager), so the dataset must be
 * a demo-only one.
 *
 * The outcome is what Meta answered, never a guess: no answer, or an answer that can't be read, is
 * `unknown`. A retry is safe because Meta keeps the first copy of an `event_id` and `event_name`.
 */
export const META_API_VERSION = "v27.0";
export const META_API_BASE_URL = "https://graph.facebook.com";
export const META_MAX_EVENTS = 1_000;

export interface MetaCapiConfig {
  datasetId: string;
  accessToken: string;
  testEventCode: string;
  /** Override only to point at a local fake. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type MetaErrorClass =
  | "bad_data"
  | "config"
  | "auth"
  | "rate_limited"
  | "transient"
  | "unclassified";

export interface MetaRequestBody {
  data: readonly MetaServerEvent[];
  test_event_code: string;
}

export type MetaOutcome = {
  /** What was sent, without the access token. */
  request: MetaRequestBody;
  httpStatus: number | null;
  /** Meta's answer as it came: parsed JSON, else the text (truncated to 4 kB). Null when none came. */
  response: unknown;
  traceId: string | null;
} & (
  | { status: "accepted"; eventsReceived: number }
  | { status: "partial"; eventsReceived: number; reason: string }
  | { status: "rejected"; errorClass: MetaErrorClass; reason: string }
  | { status: "unknown"; errorClass: MetaErrorClass; reason: string }
);

interface GraphError {
  message?: string;
  code?: number;
  error_subcode?: number;
  is_transient?: boolean;
  error_user_title?: string;
  error_user_msg?: string;
  fbtrace_id?: string;
}

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80004]);

/** Our reading of a Graph API error. The code list is from the Graph error handling pages. */
export function classifyMetaError(httpStatus: number, error: GraphError | null): MetaErrorClass {
  const code = error?.code;
  if (httpStatus === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
    return "rate_limited";
  }
  if (code === 190 || code === 102 || httpStatus === 401) return "auth";
  if (error?.is_transient || code === 1 || code === 2) return "transient";
  if (code === 10 || (code !== undefined && code >= 200 && code < 300)) return "config";
  if (code === 100) return "bad_data";
  return "unclassified";
}

export function createMetaClient(config: MetaCapiConfig) {
  for (const name of ["datasetId", "accessToken", "testEventCode"] as const) {
    if (!config[name]?.trim()) throw new TypeError(`Meta CAPI client: ${name} is required`);
  }
  if (!/^\d+$/.test(config.datasetId)) {
    throw new TypeError("Meta CAPI client: datasetId must be numeric");
  }
  const send = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 15_000;
  const base = (config.baseUrl ?? META_API_BASE_URL).replace(/\/+$/, "");
  const url = `${base}/${META_API_VERSION}/${config.datasetId}/events`;

  return {
    url,
    async send(events: readonly MetaServerEvent[]): Promise<MetaOutcome> {
      if (events.length === 0 || events.length > META_MAX_EVENTS) {
        throw new RangeError(`Meta takes 1 to ${META_MAX_EVENTS} events per request`);
      }
      const request: MetaRequestBody = { data: events, test_event_code: config.testEventCode };
      let httpStatus: number;
      let text: string;
      try {
        // A form body, as in Meta's examples, so the token is never in a URL.
        const answer = await send(url, {
          method: "POST",
          body: new URLSearchParams({
            data: JSON.stringify(events),
            test_event_code: config.testEventCode,
            access_token: config.accessToken,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        httpStatus = answer.status;
        text = await answer.text();
      } catch (cause) {
        const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
        return {
          request,
          httpStatus: null,
          response: null,
          traceId: null,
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
      const parsed = (typeof body === "object" && body !== null ? body : {}) as {
        events_received?: unknown;
        fbtrace_id?: string;
        error?: GraphError;
      };
      const error = parsed.error ?? null;
      const answered = {
        request,
        httpStatus,
        response: body,
        traceId: parsed.fbtrace_id ?? error?.fbtrace_id ?? null,
      };
      if (httpStatus >= 200 && httpStatus < 300) {
        const received = parsed.events_received;
        if (typeof received !== "number") {
          return {
            ...answered,
            status: "unknown",
            errorClass: "unclassified",
            reason: `HTTP ${httpStatus} without events_received`,
          };
        }
        if (received === events.length) {
          return { ...answered, status: "accepted", eventsReceived: received };
        }
        return {
          ...answered,
          status: "partial",
          eventsReceived: received,
          reason: `events_received ${received} of ${events.length}`,
        };
      }
      const errorClass = classifyMetaError(httpStatus, error);
      const reason = [
        `HTTP ${httpStatus}`,
        error?.code === undefined ? null : `code ${error.code}`,
        error?.error_subcode === undefined ? null : `subcode ${error.error_subcode}`,
        error?.error_user_title ?? error?.message ?? null,
      ]
        .filter(Boolean)
        .join(", ");
      // A server error may have come after the events were stored.
      if (httpStatus >= 500 && errorClass !== "rate_limited") {
        return { ...answered, status: "unknown", errorClass: "transient", reason };
      }
      return { ...answered, status: "rejected", errorClass, reason };
    },
  };
}

export type MetaClient = ReturnType<typeof createMetaClient>;

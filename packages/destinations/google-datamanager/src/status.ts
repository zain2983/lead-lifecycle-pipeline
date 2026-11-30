/**
 * `requestStatus:retrieve`: what Google did with an ingest (docs/adr/0004-google-data-manager.md).
 *
 * https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve
 * https://developers.google.com/data-manager/api/devguides/diagnostics
 */

export interface ReasonCount {
  reason: string;
  recordCount: number;
  /** Positions in the request's `events`, where Google gives them. */
  recordIndices?: number[];
}

export interface RequestOutcome {
  /** Our delivery state: `pending` while Google is still processing. */
  state: "pending" | "accepted" | "partial" | "rejected";
  /** Google's `requestStatus`, verbatim. */
  requestStatus: string;
  errors: ReasonCount[];
  warnings: ReasonCount[];
}

export const TOO_RECENT_CLICK = "PROCESSING_ERROR_REASON_TOO_RECENT_CLICK";

const STATES: Record<string, RequestOutcome["state"]> = {
  SUCCESS: "accepted",
  PARTIAL_SUCCESS: "partial",
  FAILED: "rejected",
  PROCESSING: "pending",
};

interface RawCount {
  reason?: unknown;
  recordCount?: unknown;
  recordIndices?: unknown;
}

function counts(raw: RawCount[] | undefined): ReasonCount[] {
  return (raw ?? []).map((c) => ({
    reason: String(c.reason ?? "PROCESSING_ERROR_REASON_UNSPECIFIED"),
    // int64 comes as a string.
    recordCount: Number(c.recordCount ?? 0),
    ...(Array.isArray(c.recordIndices) ? { recordIndices: c.recordIndices as number[] } : {}),
  }));
}

/**
 * Read the answer for a request with one destination. A status this code doesn't know stays `pending`
 * (it is polled again, and ends as `unknown` after 24 h); null when the answer holds no status at all.
 */
export function readRequestStatus(body: unknown): RequestOutcome | null {
  const first = (
    body as {
      requestStatusPerDestination?: {
        requestStatus?: unknown;
        errorInfo?: { errorCounts?: RawCount[] };
        warningInfo?: { warningCounts?: RawCount[] };
      }[];
    } | null
  )?.requestStatusPerDestination?.[0];
  if (typeof first?.requestStatus !== "string") return null;
  return {
    state: STATES[first.requestStatus] ?? "pending",
    requestStatus: first.requestStatus,
    errors: counts(first.errorInfo?.errorCounts),
    warnings: counts(first.warningInfo?.warningCounts),
  };
}

/** `FAILED: PROCESSING_ERROR_REASON_X x1` — Google's own words. */
export function describeOutcome(outcome: RequestOutcome): string {
  const reasons = outcome.errors.map((e) => `${e.reason} x${e.recordCount}`).join(", ");
  return reasons ? `${outcome.requestStatus}: ${reasons}` : outcome.requestStatus;
}

/**
 * Per-row results for a batch: a row named by an error's `recordIndices` failed. In a partial batch where
 * Google gives no indices, no row can be called either way (`partial`).
 */
export function rowOutcomes(
  outcome: RequestOutcome,
  rows: number,
): { state: RequestOutcome["state"]; reasons: string[] }[] {
  const attributable =
    outcome.errors.length > 0 && outcome.errors.every((e) => e.recordIndices?.length);
  return Array.from({ length: rows }, (_, index) => {
    const reasons = outcome.errors
      .filter((e) => !attributable || e.recordIndices?.includes(index))
      .map((e) => e.reason);
    if (outcome.state !== "partial" || rows === 1 || !attributable) {
      return { state: outcome.state, reasons };
    }
    return { state: reasons.length > 0 ? "rejected" : "accepted", reasons };
  });
}

/** True when the only thing wrong is that the click was too recent: sending later can work. */
export function onlyTooRecentClick(outcome: RequestOutcome): boolean {
  return (
    outcome.state === "rejected" &&
    outcome.errors.length > 0 &&
    outcome.errors.every((e) => e.reason === TOO_RECENT_CLICK)
  );
}

export const FIRST_POLL_SECONDS = 30 * 60;
export const MAX_POLL_GAP_SECONDS = 60 * 60;
export const POLL_BACKOFF = 1.3;
export const POLL_DEADLINE_SECONDS = 24 * 60 * 60;

/**
 * Seconds to wait before poll number `poll` (1 is the first): from 30 minutes, 1.3 times longer each time,
 * at most 60 minutes. Null when `elapsedSeconds` since the ingest has reached 24 hours: stop, and call the
 * delivery `unknown`. The last poll is moved up to the deadline.
 */
export function nextPollDelaySeconds(poll: number, elapsedSeconds: number): number | null {
  if (elapsedSeconds >= POLL_DEADLINE_SECONDS) return null;
  const delay = Math.min(
    Math.round(FIRST_POLL_SECONDS * POLL_BACKOFF ** (poll - 1)),
    MAX_POLL_GAP_SECONDS,
  );
  return Math.min(delay, Math.ceil(POLL_DEADLINE_SECONDS - elapsedSeconds));
}

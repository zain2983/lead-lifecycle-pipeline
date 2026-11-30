import { gapTotals, hopTotals } from "./report.ts";
import { type Hop, reasonInfo } from "./rules.ts";
import type { Report } from "./run.ts";

/**
 * Alerts (PLAN Phase 13.4). Every outside call is off until its URL is set, and a URL is never logged: it
 * is a secret. Tested against a local fake server only; **untested against the real Slack, Sentry and Better
 * Stack services**.
 */
export interface Alert {
  /** Stable, for tests and for a person searching the channel. */
  key: string;
  title: string;
  detail: string;
  todo: string;
}

export interface GapThreshold {
  reason: string;
  hop: Hop;
  /** Fires when the count reaches this… */
  minCount: number;
  /** …and is more than this share of everything counted at that hop and destination. */
  maxShare: number;
}

/**
 * Starting values chosen for the demo's volumes, not learned from data: a real account sets them from its own
 * normal week.
 */
export const GAP_THRESHOLDS: readonly GapThreshold[] = [
  { reason: "no_click_id", hop: "conversion_events", minCount: 5, maxShare: 0.4 },
  { reason: "consent_unspecified", hop: "conversion_events", minCount: 5, maxShare: 0.3 },
  { reason: "timeout_unknown", hop: "sent", minCount: 3, maxShare: 0.05 },
  { reason: "rejected", hop: "sent", minCount: 3, maxShare: 0.05 },
  { reason: "rejected_in_processing", hop: "platform_status", minCount: 3, maxShare: 0.05 },
  { reason: "local_validation", hop: "conversion_events", minCount: 3, maxShare: 0.05 },
  { reason: "dead_lettered", hop: "conversion_events", minCount: 1, maxShare: 0 },
  { reason: "dead_lettered", hop: "sent", minCount: 1, maxShare: 0 },
  { reason: "contact_upsert_dead_lettered", hop: "leads", minCount: 1, maxShare: 0 },
  { reason: "recording_dead_lettered", hop: "stage_events", minCount: 1, maxShare: 0 },
];

export function reconciliationAlerts(
  report: Report,
  thresholds: readonly GapThreshold[] = GAP_THRESHOLDS,
): Alert[] {
  const alerts: Alert[] = [];
  const range = report.from === report.to ? report.from : `${report.from} to ${report.to}`;
  if (report.unexplainedGap > 0) {
    alerts.push({
      key: "unexplained_gap",
      title: `${report.unexplainedGap} records are unexplained (${range})`,
      detail: [...new Set(report.unexplained.map((u) => `${u.hop}: ${u.why}`))]
        .slice(0, 5)
        .join("; "),
      todo: "Read the Unexplained table of the report. Treat it as lost until proven otherwise.",
    });
  }
  const totals = hopTotals(report);
  // One total per reason: `rejected:config` and `rejected:bad_data` count together.
  const counts = new Map<string, number>();
  for (const gap of gapTotals(report.rows)) {
    const key = `${gap.hop}|${gap.destination}|${gap.reason.split(":")[0]}`;
    counts.set(key, (counts.get(key) ?? 0) + gap.count);
  }
  for (const [key, count] of counts) {
    const [hop = "", destination = "", reason = ""] = key.split("|");
    const threshold = thresholds.find((t) => t.hop === hop && t.reason === reason);
    const total = totals.find((t) => t.hop === hop && t.destination === destination)?.total ?? 0;
    if (!threshold || total === 0) continue;
    const share = count / total;
    if (count < threshold.minCount || share <= threshold.maxShare) continue;
    const info = reasonInfo(reason);
    alerts.push({
      key: `gap:${reason}:${destination}`,
      title: `${reason} for ${destination}: ${count} of ${total} (${Math.round(share * 100)}%), ${range}`,
      detail: info.plain,
      todo: info.todo,
    });
  }
  return alerts;
}

export interface QueueState {
  queue: string;
  deadLetterSize: number;
  /** The longest any contact has been held behind a failed job, in seconds. */
  blockedSeconds: number | null;
  blocked: number;
}

/** A hold longer than one sweep interval (a Phase 4 finding). */
export const BLOCKED_ALERT_SECONDS = 10 * 60;

/** Alerts for dead-letter queues that grew since `previous`, and for contacts held too long. */
export function queueAlerts(
  queues: readonly QueueState[],
  previous: Readonly<Record<string, number>>,
): Alert[] {
  return queues.flatMap((q) => {
    const found: Alert[] = [];
    const before = previous[q.queue] ?? 0;
    if (q.deadLetterSize > before) {
      found.push({
        key: `dlq_growth:${q.queue}`,
        title: `${q.queue}: dead-letter queue grew from ${before} to ${q.deadLetterSize}`,
        detail: "Jobs failed every retry and are parked.",
        todo: `pnpm ops queues, fix the cause, then pnpm ops replay --queue ${q.queue}.`,
      });
    }
    if (q.blocked > 0 && (q.blockedSeconds ?? Number.POSITIVE_INFINITY) > BLOCKED_ALERT_SECONDS) {
      found.push({
        key: `blocked:${q.queue}`,
        title: `${q.queue}: ${q.blocked} contact(s) held behind a failed job`,
        detail: `Longest: ${q.blockedSeconds ?? "?"} seconds. Their later events are not being processed.`,
        todo: "pnpm ops queues, then replay or delete the failed job.",
      });
    }
    return found;
  });
}

/** What became of one outside call. A timeout is `unknown`: it may have arrived. */
export type Delivery =
  | { outcome: "off" }
  | { outcome: "sent"; status: number }
  | { outcome: "failed"; status: number | null }
  | { outcome: "unknown" };

async function call(
  url: string | undefined,
  init: RequestInit,
  timeoutMs: number,
): Promise<Delivery> {
  if (!url) return { outcome: "off" };
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.ok
      ? { outcome: "sent", status: response.status }
      : { outcome: "failed", status: response.status };
  } catch (error) {
    // The error text can hold the URL, so it goes nowhere.
    const name = (error as Error).name;
    return name === "TimeoutError" || name === "AbortError"
      ? { outcome: "unknown" }
      : { outcome: "failed", status: null };
  }
}

const escapeSlack = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function slackText(alerts: readonly Alert[], context: string): string {
  return [
    `*${alerts.length} alert(s)*: ${escapeSlack(context)}`,
    ...alerts.map(
      (a) =>
        `• *${escapeSlack(a.title)}*\n   ${escapeSlack(a.detail)}\n   What to do: ${escapeSlack(a.todo)}`,
    ),
  ].join("\n");
}

/** One message to a Slack incoming webhook. Nothing is sent when there is nothing to say. */
export function sendSlack(
  url: string | undefined,
  alerts: readonly Alert[],
  context: string,
  timeoutMs = 10_000,
): Promise<Delivery> {
  if (alerts.length === 0) return Promise.resolve({ outcome: "off" });
  return call(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: slackText(alerts, context) }),
    },
    timeoutMs,
  );
}

export type CheckInStatus = "in_progress" | "ok" | "error";

/**
 * A Sentry cron check-in over HTTP (`<monitor URL>?status=…`). Sentry raises the "missed" alert itself when
 * no check-in arrives on schedule.
 */
export function sentryCheckIn(
  url: string | undefined,
  status: CheckInStatus,
  timeoutMs = 10_000,
): Promise<Delivery> {
  if (!url) return Promise.resolve({ outcome: "off" });
  const target = new URL(url);
  target.searchParams.set("status", status);
  return call(target.toString(), { method: "GET" }, timeoutMs);
}

/** A Better Stack heartbeat: its URL on success, `<URL>/fail` on failure. Silence also raises its alert. */
export function heartbeatPing(
  url: string | undefined,
  ok: boolean,
  timeoutMs = 10_000,
): Promise<Delivery> {
  if (!url) return Promise.resolve({ outcome: "off" });
  return call(ok ? url : `${url.replace(/\/+$/, "")}/fail`, { method: "GET" }, timeoutMs);
}

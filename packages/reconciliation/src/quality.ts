import { AD_DESTINATIONS, type AdDestinationName } from "@repo/core";
import type { EventFact, LeadFactRow } from "./facts.ts";

/** Match-quality coverage and attribution lag (PLAN Phase 13.2). */
export interface MatchCoverage {
  destination: AdDestinationName;
  /** Conversions recorded, and how many of them a request left for. Shares are of the sent ones. */
  conversions: number;
  sent: number;
  /** Sent requests carrying each identifier, as the ledger's redacted request shows. */
  withClickId: number;
  withFbc: number;
  withFbp: number;
  withEmail: number;
  withPhone: number;
  withEmailOrPhone: number;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const first = (value: unknown) => record(Array.isArray(value) ? value[0] : undefined);

type SentAttempt = Pick<
  EventFact["deliveryAttempts"][number],
  "destination" | "mode" | "requestRedacted"
>;
/** What coverage reads of a conversion: its stored requests, oldest first. */
export type SentEvent = { deliveryAttempts: readonly SentAttempt[] };

/** The name of each platform's click ID in a sent request. */
const CLICK_ID_SENT: Record<AdDestinationName, readonly string[]> = {
  google: ["gclid", "gbraid", "wbraid"],
  meta: ["fbc"],
  microsoft: ["msclkid"],
  tiktok: ["ttclid"],
};

/** The identifier names one redacted request held. The values are masked; the names are what was sent. */
export function identifiersSent(destination: AdDestinationName, request: unknown): Set<string> {
  const body = record(request);
  if (destination === "meta") return new Set(Object.keys(record(first(body.data).user_data)));
  if (destination === "microsoft") {
    const row = first(body.OfflineConversions);
    return new Set(row.MicrosoftClickId ? ["msclkid"] : []);
  }
  if (destination === "tiktok") {
    // TikTok calls them `email` and `phone`; the report uses one name for each.
    const short: Record<string, string> = { email: "em", phone: "ph" };
    return new Set(Object.keys(record(first(body.data).user)).map((k) => short[k] ?? k));
  }
  const event = first(body.events);
  const names = Object.keys(record(event.adIdentifiers));
  // ADR 0004: we never send userData to Google (ADR 0004); counted anyway, so a change would show.
  for (const identifier of (record(event.userData).userIdentifiers as unknown[]) ?? []) {
    const keys = record(identifier);
    if (keys.emailAddress) names.push("em");
    if (keys.phoneNumber) names.push("ph");
  }
  return new Set(names);
}

export function matchCoverage(events: readonly SentEvent[]): MatchCoverage[] {
  return AD_DESTINATIONS.map((destination) => {
    const sets = events.flatMap((event) => {
      const last = event.deliveryAttempts
        .filter((a) => a.destination === destination && a.mode !== "validate_only")
        .at(-1);
      return last ? [identifiersSent(destination, last.requestRedacted)] : [];
    });
    const having = (...names: string[]) => sets.filter((s) => names.some((n) => s.has(n))).length;
    return {
      destination,
      conversions: events.length,
      sent: sets.length,
      withClickId: having(...CLICK_ID_SENT[destination]),
      withFbc: having("fbc"),
      withFbp: having("fbp"),
      withEmail: having("em"),
      withPhone: having("ph"),
      withEmailOrPhone: having("em", "ph"),
    };
  });
}

export interface Spread {
  count: number;
  medianHours: number | null;
  p90Hours: number | null;
}

export interface StageLag {
  action: string;
  conversions: number;
  /** Ad click → the stage, where the click time is known. */
  clickToStage: Spread;
  /** Form (or contact) → the stage. */
  leadToStage: Spread;
  /** The stage → the first request to a platform. */
  stageToSend: Spread;
}

/** Nearest-rank percentile of hours. */
export function spread(hours: readonly number[]): Spread {
  const sorted = [...hours].sort((a, b) => a - b);
  const at = (p: number) => {
    const value = sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
    return value === undefined ? null : Math.round(value * 10) / 10;
  };
  return { count: sorted.length, medianHours: at(0.5), p90Hours: at(0.9) };
}

export function stageLags(
  events: readonly EventFact[],
  leads: ReadonlyMap<string, LeadFactRow>,
): StageLag[] {
  const hours = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 3_600_000;
  const actions = [...new Set(events.map((e) => e.action))].sort();
  return actions.map((action) => {
    const mine = events.filter((e) => e.action === action);
    return {
      action,
      conversions: mine.length,
      clickToStage: spread(mine.flatMap((e) => (e.clickAt ? [hours(e.clickAt, e.eventTime)] : []))),
      leadToStage: spread(
        mine.flatMap((e) => {
          const lead = leads.get(e.leadId);
          return lead ? [hours(lead.submittedAt, e.eventTime)] : [];
        }),
      ),
      stageToSend: spread(
        mine.flatMap((e) => {
          const sent = e.deliveryAttempts.find((a) => a.mode !== "validate_only");
          return sent ? [hours(e.eventTime, sent.startedAt)] : [];
        }),
      ),
    };
  });
}

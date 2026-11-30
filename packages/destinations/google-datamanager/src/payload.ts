import { type ConsentValue, CURRENCY } from "@repo/core";

/**
 * The `events:ingest` request (PLAN Phase 10.3, docs/adr/0004-google-data-manager.md). No `userData`: there
 * is no field here that could carry it.
 *
 * Reference (read 2026-11-29):
 * https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
 */

export interface GoogleDestinationConfig {
  /** The manager account (`loginAccount`). Digits only. */
  loginAccountId: string;
  /** The client account that owns the conversion action (`operatingAccount`). Digits only. */
  operatingAccountId: string;
  /** The `UPLOAD_CLICKS` conversion action (`productDestinationId`). Digits only. */
  conversionActionId: string;
}

export interface GoogleConversion {
  /** Our event ID, as `transactionId`. */
  eventId: string;
  eventTime: Date;
  value: number | null;
  clickIds: { gclid?: string | null; gbraid?: string | null; wbraid?: string | null };
  consent: { adUserData: ConsentValue; adPersonalization: ConsentValue };
}

export type GoogleConsent = "CONSENT_GRANTED" | "CONSENT_DENIED" | "CONSENT_STATUS_UNSPECIFIED";

export interface GoogleEvent {
  transactionId: string;
  eventTimestamp: string;
  eventSource: "WEB";
  adIdentifiers: { gclid: string } | { gbraid: string } | { wbraid: string };
  conversionValue?: number;
  currency?: string;
  consent: { adUserData: GoogleConsent; adPersonalization: GoogleConsent };
}

export interface GoogleIngestRequest {
  destinations: [
    {
      operatingAccount: { accountType: "GOOGLE_ADS"; accountId: string };
      loginAccount: { accountType: "GOOGLE_ADS"; accountId: string };
      productDestinationId: string;
    },
  ];
  events: GoogleEvent[];
  validateOnly: boolean;
}

export const GOOGLE_MAX_EVENTS = 2_000;

const CONSENT: Record<ConsentValue, GoogleConsent> = {
  granted: "CONSENT_GRANTED",
  denied: "CONSENT_DENIED",
  unspecified: "CONSENT_STATUS_UNSPECIFIED",
};

export interface EventProblem {
  /** The event's position in the batch, or -1 for the request itself. */
  index: number;
  eventId: string | null;
  problem: string;
}

export type GoogleBuildResult =
  | { ok: true; request: GoogleIngestRequest }
  | { ok: false; problems: EventProblem[] };

/**
 * Build one request, checking every event first: Google processes nothing when one record fails request
 * validation, so one bad event fails the whole batch here too, with every problem listed.
 */
export function buildIngestRequest(
  destination: GoogleDestinationConfig,
  conversions: readonly GoogleConversion[],
  options: { validateOnly: boolean; now?: Date },
): GoogleBuildResult {
  const now = options.now ?? new Date();
  const problems: EventProblem[] = [];
  const request = (index: number, problem: string) =>
    problems.push({ index, eventId: conversions[index]?.eventId ?? null, problem });

  for (const [name, value] of Object.entries(destination)) {
    if (!/^\d+$/.test(value)) request(-1, `${name} must be digits only (no hyphens)`);
  }
  if (conversions.length === 0 || conversions.length > GOOGLE_MAX_EVENTS) {
    request(-1, `a request takes 1 to ${GOOGLE_MAX_EVENTS} events`);
  }
  const seen = new Set<string>();
  const events: GoogleEvent[] = [];
  conversions.forEach((c, index) => {
    const before = problems.length;
    if (!c.eventId) request(index, "transactionId is empty");
    else if (seen.has(c.eventId)) request(index, "transactionId appears twice in the batch");
    seen.add(c.eventId);
    const time = c.eventTime.getTime();
    if (Number.isNaN(time)) request(index, "eventTimestamp is not a time");
    else if (time > now.getTime()) request(index, "eventTimestamp is in the future");
    // Exactly one click ID goes out, gclid first.
    const { gclid, gbraid, wbraid } = c.clickIds;
    const adIdentifiers = gclid ? { gclid } : gbraid ? { gbraid } : wbraid ? { wbraid } : undefined;
    if (!adIdentifiers) request(index, "one of gclid, gbraid or wbraid is required");
    if (c.value !== null && !(Number.isFinite(c.value) && c.value >= 0)) {
      request(index, "conversionValue must be a non-negative number");
    }
    if (problems.length > before || !adIdentifiers) return;
    events.push({
      transactionId: c.eventId,
      // An absolute instant (RFC 3339, UTC).
      eventTimestamp: c.eventTime.toISOString(),
      eventSource: "WEB",
      adIdentifiers,
      ...(c.value === null ? {} : { conversionValue: c.value, currency: CURRENCY }),
      consent: {
        adUserData: CONSENT[c.consent.adUserData],
        adPersonalization: CONSENT[c.consent.adPersonalization],
      },
    });
  });
  if (problems.length > 0) return { ok: false, problems };
  const account = (accountId: string) => ({ accountType: "GOOGLE_ADS" as const, accountId });
  return {
    ok: true,
    request: {
      destinations: [
        {
          operatingAccount: account(destination.operatingAccountId),
          loginAccount: account(destination.loginAccountId),
          productDestinationId: destination.conversionActionId,
        },
      ],
      events,
      validateOnly: options.validateOnly,
    },
  };
}

/** The click ID prefix every uploaded event must carry (ADR 0004, the ingest rule). */
export const SYNTHETIC_GCLID_PREFIX = "synthetic-gclid-";

/**
 * ADR 0004's ingest rule, rules 2 and 3: only labelled synthetic gclids, and no user data. There is no
 * option that turns it off.
 */
export function ingestRuleProblems(conversions: readonly GoogleConversion[]): EventProblem[] {
  return conversions.flatMap((c, index) => {
    const found: string[] = [];
    if (!c.clickIds.gclid?.startsWith(SYNTHETIC_GCLID_PREFIX)) {
      found.push(`ingest rule: the gclid must start with ${SYNTHETIC_GCLID_PREFIX}`);
    }
    if ("userData" in c) found.push("ingest rule: no userData is sent");
    return found.map((problem) => ({ index, eventId: c.eventId, problem }));
  });
}

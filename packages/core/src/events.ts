import { createHash } from "node:crypto";

/**
 * Conversion actions and the identity of one conversion event (PLAN Phase 8.3, docs/signal-design.md).
 *
 * `event_id` goes to Meta as `event_id` and to Google's Data Manager API as `transactionId`. No timestamp
 * goes into it, so a retry, a replay or a re-delivered webhook gives the same ID.
 */

export interface ConversionActionSpec {
  /** Can happen again to the same lead, so each event needs an occurrence key (call, booking, deal, order). */
  repeatable: boolean;
  /** A sales outcome a person records, so it may be a primary signal. */
  primaryEligible: boolean;
}

/** Same values and rules as the `conversion_action` enum and its CHECK constraints (a test compares them). */
export const CONVERSION_ACTIONS = {
  lead: { repeatable: false, primaryEligible: false },
  call: { repeatable: true, primaryEligible: false },
  mql: { repeatable: false, primaryEligible: false },
  qualified_call: { repeatable: false, primaryEligible: false },
  sql_accepted: { repeatable: false, primaryEligible: true },
  verified: { repeatable: false, primaryEligible: true },
  showed: { repeatable: true, primaryEligible: true },
  closed_won: { repeatable: true, primaryEligible: true },
  admit: { repeatable: true, primaryEligible: true },
} as const satisfies Record<string, ConversionActionSpec>;

export type ConversionActionName = keyof typeof CONVERSION_ACTIONS;

export interface ConversionEventIdentity {
  /** `lead.id`, lower-case as Postgres returns it. */
  leadId: string;
  action: ConversionActionName;
  /** Required for a repeatable action, refused for a once-per-lead one. */
  occurrenceKey?: string;
  /**
   * `lead.browser_event_id`, only for the website `lead`: the browser made it at submit and the Pixel has
   * already sent it, so the server must reuse it exactly.
   */
  browserEventId?: string;
}

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function conversionEventId(identity: ConversionEventIdentity): string {
  const { leadId, action, occurrenceKey, browserEventId } = identity;
  if (!Object.hasOwn(CONVERSION_ACTIONS, action)) {
    throw new TypeError(`conversionEventId: unknown action ${action}`);
  }
  // Refused rather than lower-cased: a silently changed ID would no longer match what was already sent.
  if (!LOWER_UUID.test(leadId)) {
    throw new TypeError("conversionEventId: leadId must be a lower-case UUID");
  }
  const { repeatable } = CONVERSION_ACTIONS[action];
  if (repeatable) {
    if (!occurrenceKey || occurrenceKey !== occurrenceKey.trim()) {
      throw new TypeError(
        `conversionEventId: ${action} needs an occurrence key without surrounding spaces`,
      );
    }
  } else if (occurrenceKey !== undefined && occurrenceKey !== "") {
    throw new TypeError(`conversionEventId: ${action} happens once per lead: no occurrence key`);
  }
  if (browserEventId !== undefined) {
    if (action !== "lead") {
      throw new TypeError("conversionEventId: only the website lead reuses the browser event ID");
    }
    if (!LOWER_UUID.test(browserEventId)) {
      throw new TypeError("conversionEventId: browserEventId must be a lower-case UUID");
    }
    return browserEventId;
  }
  const name = repeatable ? `${leadId}|${action}|${occurrenceKey}` : `${leadId}|${action}`;
  return createHash("sha256").update(name, "utf8").digest("hex");
}

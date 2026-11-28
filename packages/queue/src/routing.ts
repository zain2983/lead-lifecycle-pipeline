import { CONVERSION_QUEUES, TRIAGE_QUEUE } from "./queues.ts";

/**
 * Where one stored HubSpot webhook event goes (PLAN Phase 4.1). The webhook intake calls only
 * `routeCrmEvent`.
 *
 * - A contact's `object.creation` → `triage`, whatever made the contact (a person, an import, our seed).
 * - A stage or disposition change → logged with the conversion queues it would use. **Part B enqueues
 *   nothing to `conversion-*`**: nothing consumes those queues until Phase 10.
 * - **Loop guard:** a property change never goes to `triage`, so the HubSpot write an approval makes can't
 *   start another triage run. Changes made by our own integration are marked `ownChange`. The guard is
 *   about property changes only, never about `object.creation`.
 * - Everything else → logged. `contact.privacyDeletion` is handled by the intake itself (a DB-only purge in
 *   the same transaction), not by a queue.
 */

/** The fields routing looks at; a HubSpotWebhookEvent has all of them. */
export interface RoutableCrmEvent {
  portalId: number;
  objectId: number;
  subscriptionType: string;
  objectTypeId?: string;
  propertyName?: string;
  changeSource?: string;
  occurredAt: number;
}

/** HubSpot's object type ID for contacts (seen on a live `object.creation`, 2026-11-28). */
export const CONTACT_OBJECT_TYPE_ID = "0-1";

/**
 * `changeSource` values our own writes arrive with.
 *
 * `INTEGRATION` was seen live (2026-11-28) for API writes made with a service key.
 * UNVERIFIED (live check pending): that writes by our OAuth app, or by Sim's HubSpot block, carry the same
 * value, and what `sourceId` holds for them (for the service key it was that key's ID). Routing doesn't
 * read `sourceId`, so any integration's write counts as possibly ours. Nothing that sends a job depends on
 * this list: no property change goes to `triage`, whatever its source.
 */
export const OWN_CHANGE_SOURCES = ["INTEGRATION"] as const;

/** The property subscriptions that are stage or disposition changes, by subscription type. */
export const CONVERSION_TRIGGERS: Readonly<Record<string, readonly string[]>> = {
  "contact.propertyChange": ["lifecyclestage", "hs_lead_status", "triage_disposition"],
  "deal.propertyChange": ["dealstage"],
};

/** The `triage` job's payload. IDs as strings: pg-boss stores JSON, and CrmEvent IDs are bigints. */
export interface TriageJobData {
  crmEventId: string;
  dedupeKey: string;
  portalId: string;
  contactId: string;
  occurredAt: string;
}

export type RoutingDecision =
  | { action: "enqueue"; queue: typeof TRIAGE_QUEUE; reason: string }
  | {
      action: "log_only";
      reason: string;
      /** The queues this event would go to once something consumes them. */
      wouldEnqueue?: readonly string[];
      /** A property change our own integration may have made. */
      ownChange?: true;
    };

export function routeCrmEvent(event: RoutableCrmEvent): RoutingDecision {
  const { subscriptionType, objectTypeId, propertyName } = event;
  if (subscriptionType === "object.creation") {
    if (objectTypeId === CONTACT_OBJECT_TYPE_ID) {
      return { action: "enqueue", queue: TRIAGE_QUEUE, reason: "contact created" };
    }
    // Without objectTypeId the event is logged, not guessed at, so a missing field shows up in the logs.
    return {
      action: "log_only",
      reason: objectTypeId
        ? `object.creation for object type ${objectTypeId}: not routed`
        : "object.creation without objectTypeId: not routed",
    };
  }
  if (subscriptionType === "contact.privacyDeletion") {
    return { action: "log_only", reason: "privacy deletion: purged by the intake, no job" };
  }

  const what = `${subscriptionType}${propertyName ? ` (${propertyName})` : ""}`;
  if (!subscriptionType.endsWith(".propertyChange")) {
    return { action: "log_only", reason: `${what}: not routed` };
  }
  const own = (OWN_CHANGE_SOURCES as readonly string[]).includes(event.changeSource ?? "");
  const guard = own ? "; changed by an integration, possibly ours: never back to triage" : "";
  const isTrigger = CONVERSION_TRIGGERS[subscriptionType]?.includes(propertyName ?? "") ?? false;
  return {
    action: "log_only",
    reason: isTrigger
      ? `${what}: stage or disposition change; nothing consumes the conversion queues before Phase 10${guard}`
      : `${what}: not a stage or disposition change${guard}`,
    ...(isTrigger ? { wouldEnqueue: CONVERSION_QUEUES } : {}),
    ...(own ? { ownChange: true as const } : {}),
  };
}

import { deterministicJobId } from "@repo/core";
import { CONVERSION_RECORD_QUEUE, contactKey, TRIAGE_QUEUE } from "./queues.ts";

/**
 * Where one stored HubSpot webhook event goes (PLAN Phases 4.1 and 10.1). The webhook intake calls only
 * `routeCrmEvent`. Which platform an event is finally sent to is a later decision, made by the worker
 * with the lead's facts (`routeToDestination` in @repo/core).
 *
 * - A contact's `object.creation` → `triage`, whatever made the contact (a person, an import, our seed).
 * - A stage or disposition change → one `conversion-record` job, whoever made it (the sales simulator
 *   writes through the API too). The worker fans it out to the destinations.
 * - **Loop guard:** a property change never goes to `triage`, so the HubSpot write an approval makes can't
 *   start another triage run. Changes made by an integration are marked `ownChange`. The guard is about
 *   property changes only, never about `object.creation`.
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

/**
 * The payload of the `conversion-record` job made by the intake. A deal event carries only the deal's ID: the
 * worker resolves the contact. `contactId` is set for contact events (a privacy purge matches on it).
 */
export interface ConversionCrmJobData {
  kind: "crm_change";
  crmEventId: string;
  dedupeKey: string;
  portalId: string;
  objectType: "contact" | "deal";
  objectId: string;
  contactId?: string;
  occurredAt: string;
}

/** The `hubspot-upsert` job: the web form's Lead and the portal it goes to. No personal data. */
export interface HubSpotUpsertJobData {
  leadId: string;
  portalId: string;
}

export type RoutingDecision =
  | { action: "enqueue"; queue: typeof TRIAGE_QUEUE; reason: string }
  | {
      action: "enqueue_conversion";
      queue: typeof CONVERSION_RECORD_QUEUE;
      objectType: "contact" | "deal";
      reason: string;
      /** A property change our own integration may have made. It never goes back to triage. */
      ownChange?: true;
    }
  | {
      action: "log_only";
      reason: string;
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
  const ownChange = own ? { ownChange: true as const } : {};
  if (CONVERSION_TRIGGERS[subscriptionType]?.includes(propertyName ?? "")) {
    return {
      action: "enqueue_conversion",
      queue: CONVERSION_RECORD_QUEUE,
      objectType: subscriptionType === "deal.propertyChange" ? "deal" : "contact",
      reason: `${what}: stage or disposition change${guard}`,
      ...ownChange,
    };
  }
  return {
    action: "log_only",
    reason: `${what}: not a stage or disposition change${guard}`,
    ...ownChange,
  };
}

/**
 * The job ID for a stored CRM event's job on `queue`: deterministic from its dedupe key, so the intake and
 * `ops backfill` can't make two jobs for one change.
 */
export function crmEventJobId(queue: string, dedupeKey: string): string {
  return deterministicJobId(`${queue}:${dedupeKey}`);
}

/** The FIFO key of a conversion job: per contact, or per deal where the event names only the deal. */
export function conversionJobKey(
  portalId: number | bigint | string,
  objectType: "contact" | "deal",
  objectId: number | bigint | string,
): string {
  return objectType === "contact" ? contactKey(portalId, objectId) : `${portalId}:deal:${objectId}`;
}

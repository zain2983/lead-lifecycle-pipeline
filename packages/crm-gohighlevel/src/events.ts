import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * The webhook bodies this pipeline reads (docs/adr/0018-gohighlevel.md, decision 1).
 * https://marketplace.gohighlevel.com/docs/webhook/ContactCreate, …/OpportunityStageUpdate and the others
 * (read 2026-12-01). Built from those pages: no live delivery has been seen. `timestamp` and `webhookId` are
 * in HighLevel's logged samples and its guides, not in the per-event schemas.
 */
export const CONTACT_EVENT_TYPES = ["ContactCreate", "ContactUpdate"] as const;
export const OPPORTUNITY_EVENT_TYPES = [
  "OpportunityCreate",
  "OpportunityStageUpdate",
  "OpportunityStatusUpdate",
] as const;
export const EVENT_TYPES = [...CONTACT_EVENT_TYPES, ...OPPORTUNITY_EVENT_TYPES] as const;

export type GoHighLevelEventType = (typeof EVENT_TYPES)[number];
export type OpportunityEventType = (typeof OPPORTUNITY_EVENT_TYPES)[number];

export const isOpportunityEvent = (type: string): type is OpportunityEventType =>
  (OPPORTUNITY_EVENT_TYPES as readonly string[]).includes(type);
const isHandled = (type: string): type is GoHighLevelEventType =>
  (EVENT_TYPES as readonly string[]).includes(type);

/** HighLevel's record, location, pipeline and stage IDs: letters, digits, `-` and `_`. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const id = z.string().regex(ID_PATTERN);
/** Missing, null and empty all mean "not sent". */
const optionalId = z
  .union([id, z.literal("")])
  .nullish()
  .transform((value) => value || null);

const base = {
  locationId: id,
  webhookId: id,
  timestamp: z.iso.datetime({ offset: true }),
  appId: optionalId,
  id,
};

const contactSchema = z.looseObject({ ...base, email: z.string().nullish() });
const opportunitySchema = z.looseObject({
  ...base,
  contactId: optionalId,
  pipelineId: optionalId,
  pipelineStageId: optionalId,
  status: z.string().max(40).nullish(),
  monetaryValue: z.number().nonnegative().max(1_000_000_000).nullish(),
});

export interface GoHighLevelWebhook {
  type: GoHighLevelEventType;
  locationId: string;
  webhookId: string;
  appId: string | null;
  occurredAt: Date;
  /** The contact's or the opportunity's ID, by `type`. */
  objectId: string;
  contactId: string | null;
  pipelineId: string | null;
  pipelineStageId: string | null;
  /** Lower-cased. */
  status: string | null;
  monetaryValue: number | null;
  /** A contact's address, for linking it to our lead. Used and dropped, never stored. */
  email: string | null;
}

export type ParsedWebhook =
  | { kind: "event"; event: GoHighLevelWebhook }
  /** A type this pipeline doesn't read. */
  | { kind: "ignored"; type: string }
  /** Field names and reasons only: the values may be personal data. */
  | { kind: "invalid"; issues: string[] };

const issuesOf = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.join(".") || "(root)"} (${issue.code})`);

/** One verified raw body → an event, a type to drop, or why it can't be read. */
export function parseWebhook(rawBody: string): ParsedWebhook {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { kind: "invalid", issues: ["(root) (not JSON)"] };
  }
  const typed = z.looseObject({ type: z.string().min(1).max(100) }).safeParse(body);
  if (!typed.success) return { kind: "invalid", issues: issuesOf(typed.error) };
  const { type } = typed.data;
  if (!isHandled(type)) return { kind: "ignored", type: type.replaceAll(/[^A-Za-z.]/g, "") };

  const empty = {
    contactId: null,
    pipelineId: null,
    pipelineStageId: null,
    status: null,
    monetaryValue: null,
    email: null,
  };
  if (isOpportunityEvent(type)) {
    const parsed = opportunitySchema.safeParse(body);
    if (!parsed.success) return { kind: "invalid", issues: issuesOf(parsed.error) };
    const o = parsed.data;
    return {
      kind: "event",
      event: {
        ...empty,
        type,
        locationId: o.locationId,
        webhookId: o.webhookId,
        appId: o.appId,
        occurredAt: new Date(o.timestamp),
        objectId: o.id,
        contactId: o.contactId,
        pipelineId: o.pipelineId,
        pipelineStageId: o.pipelineStageId,
        status: o.status?.trim().toLowerCase() || null,
        monetaryValue: o.monetaryValue ?? null,
      },
    };
  }
  const parsed = contactSchema.safeParse(body);
  if (!parsed.success) return { kind: "invalid", issues: issuesOf(parsed.error) };
  const c = parsed.data;
  return {
    kind: "event",
    event: {
      ...empty,
      type,
      locationId: c.locationId,
      webhookId: c.webhookId,
      appId: c.appId,
      occurredAt: new Date(c.timestamp),
      objectId: c.id,
      contactId: c.id,
      email: c.email?.trim().toLowerCase() || null,
    },
  };
}

/**
 * The unique key of one delivery (`gohighlevel_event.dedupe_key`): `ghl1:` + sha256 of
 * [locationId, webhookId]. A retry of the same webhook collides on it. Bump the prefix if the list ever
 * changes.
 */
export function gohighlevelDedupeKey(
  event: Pick<GoHighLevelWebhook, "locationId" | "webhookId">,
): string {
  const identity = JSON.stringify([event.locationId, event.webhookId]);
  return `ghl1:${createHash("sha256").update(identity).digest("hex")}`;
}

import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * A Change Data Capture event, as a Pub/Sub API client hands it over after Avro decoding and after the
 * `changedFields` / `nulledFields` / `diffFields` bitmaps are expanded to field names:
 * `{ ChangeEventHeader: {…}, <record fields> }`.
 * https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-message-structure.html
 * https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-event-fields-header.html
 * (read 2026-12-01). Built from those pages: no live event has been seen.
 */
export const CHANGE_TYPES = ["CREATE", "UPDATE", "DELETE", "UNDELETE", "SNAPSHOT"] as const;
export const GAP_CHANGE_TYPES = ["GAP_CREATE", "GAP_UPDATE", "GAP_DELETE", "GAP_UNDELETE"] as const;
export const OVERFLOW_CHANGE_TYPE = "GAP_OVERFLOW";

/** The `recordIds` entry of an overflow event. */
export const EMPTY_RECORD_ID = "000000000000000AAA";

/** A record ID (15 or 18 characters), or the wildcard some field type conversions send (`001*`). */
const RECORD_ID = /^(?:[a-zA-Z0-9]{15}|[a-zA-Z0-9]{18}|[a-zA-Z0-9]{3}\*)$/;

/** True when the ID names no single record: nothing can be re-read by it. */
export const namesNoRecord = (recordId: string) =>
  recordId === EMPTY_RECORD_ID || recordId.endsWith("*");

const fieldNames = z
  .array(
    // A raw bitmap here means the client didn't decode it, and every "did this field change" answer
    // would silently be no.
    z.string().refine((name) => !/^(?:\d+-)?0x[0-9a-fA-F]+$/.test(name), "is an undecoded bitmap"),
  )
  .default([]);

export const changeEventHeaderSchema = z
  .looseObject({
    entityName: z.string().min(1),
    recordIds: z.array(z.string().regex(RECORD_ID)).min(1),
    changeType: z.enum([...CHANGE_TYPES, ...GAP_CHANGE_TYPES, OVERFLOW_CHANGE_TYPE]),
    changeOrigin: z.string().nullish(),
    transactionKey: z.string().min(1),
    sequenceNumber: z.number().int().min(1),
    /** Milliseconds since the epoch. */
    commitTimestamp: z.number().int().positive(),
    commitNumber: z.number().int().nullish(),
    commitUser: z.string().nullish(),
    changedFields: fieldNames,
    nulledFields: fieldNames,
    diffFields: fieldNames,
    /** The header field table spells it this way; the examples say `nulledFields`. */
    nulledfields: fieldNames,
  })
  .transform(({ nulledfields, ...header }) => ({
    ...header,
    changeOrigin: header.changeOrigin || null,
    commitUser: header.commitUser || null,
    nulledFields: header.nulledFields.length > 0 ? header.nulledFields : nulledfields,
  }));

export type ChangeEventHeader = z.output<typeof changeEventHeaderSchema>;
export type ChangeType = ChangeEventHeader["changeType"];

const text = z.string().nullish();

/** The record fields kept, per object. Everything else in the event is dropped unread. */
const FIELD_SCHEMAS = {
  Lead: z.object({
    Status: text,
    IsConverted: z.boolean().nullish(),
    ConvertedContactId: text,
    ConvertedOpportunityId: text,
  }),
  Opportunity: z.object({
    StageName: text,
    Amount: z.number().nullish(),
  }),
} as const;

export type SalesforceEntity = keyof typeof FIELD_SCHEMAS;
export const SALESFORCE_ENTITIES = Object.keys(FIELD_SCHEMAS) as SalesforceEntity[];
export const isSalesforceEntity = (name: string): name is SalesforceEntity =>
  Object.hasOwn(FIELD_SCHEMAS, name);

export interface RecordFields {
  Status?: string;
  IsConverted?: boolean;
  ConvertedContactId?: string;
  ConvertedOpportunityId?: string;
  StageName?: string;
  Amount?: number;
}

export interface ParsedRecord {
  /** Safe to store: no name, email or phone. */
  fields: RecordFields;
  /** A Lead's address, for linking it to our lead. Used and dropped, never stored. */
  email: string | null;
}

export class SalesforceContractError extends Error {
  override name = "SalesforceContractError";
}

/** Field names and reasons only: the values may be personal data. */
function contractError(what: string, error: z.ZodError): SalesforceContractError {
  const issues = error.issues.map((issue) => `${issue.path.join(".") || "(root)"} (${issue.code})`);
  return new SalesforceContractError(`${what} has unexpected fields: ${issues.join(", ")}`);
}

/** The allow-listed fields of a record: an event's body, or a re-read record. */
export function parseRecord(entity: string, body: unknown): ParsedRecord {
  if (!isSalesforceEntity(entity)) return { fields: {}, email: null };
  const parsed = FIELD_SCHEMAS[entity].safeParse(body);
  if (!parsed.success) throw contractError(`${entity} record`, parsed.error);
  const fields = Object.fromEntries(
    Object.entries(parsed.data).filter(([, value]) => value !== null && value !== undefined),
  ) as RecordFields;
  const email = entity === "Lead" ? (body as { Email?: unknown }).Email : null;
  return {
    fields,
    email: typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null,
  };
}

export interface ChangeEvent extends ParsedRecord {
  header: ChangeEventHeader;
}

const eventSchema = z.looseObject({ ChangeEventHeader: changeEventHeaderSchema });

/** One decoded payload → its header and allow-listed fields. Throws `SalesforceContractError`. */
export function parseChangeEvent(payload: unknown): ChangeEvent {
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success) throw contractError("change event", parsed.error);
  const header = parsed.data.ChangeEventHeader;
  // Gap and overflow events carry a header and no values (a Pub/Sub payload shows them all as null).
  const record = isGap(header.changeType)
    ? { fields: {}, email: null }
    : parseRecord(header.entityName, parsed.data);
  return { header, ...record };
}

/** A gap or overflow event: it says that something changed, never what to. */
export const isGap = (changeType: string) => changeType.startsWith("GAP_");

/**
 * The unique key of one record's part in one change (`salesforce_change_event.dedupe_key`): `sf1:` + sha256
 * of [orgId, entityName, transactionKey, sequenceNumber, recordId]. The replay ID stays out: it isn't
 * guaranteed unique, and the same change may come again under another one. Bump the prefix if the list ever
 * changes.
 */
export function salesforceDedupeKey(
  orgId: string,
  header: Pick<ChangeEventHeader, "entityName" | "transactionKey" | "sequenceNumber">,
  recordId: string,
): string {
  const identity = [
    orgId,
    header.entityName,
    header.transactionKey,
    header.sequenceNumber,
    recordId,
  ];
  return `sf1:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
}

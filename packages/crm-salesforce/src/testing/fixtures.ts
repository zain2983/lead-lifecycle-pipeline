import { randomInt, randomUUID } from "node:crypto";

/**
 * Synthetic change events in the shape of the documentation's examples (every record field present,
 * unchanged ones null, as the Pub/Sub API delivers them; bitmaps already expanded to names). Not captured
 * from any org. Names are fictional and addresses use reserved domains.
 */
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** A made-up 18-character ID with a standard key prefix (`00Q` Lead, `006` Opportunity, `005` User). */
export function fakeId(prefix: "00Q" | "006" | "005" | "00D" | "003" | "001"): string {
  let id: string = prefix;
  while (id.length < 18) id += ALPHABET[randomInt(ALPHABET.length)];
  return id;
}

const EMPTY_FIELDS: Record<string, Record<string, null>> = {
  Lead: {
    Name: null,
    Company: null,
    Email: null,
    Phone: null,
    Status: null,
    IsConverted: null,
    ConvertedAccountId: null,
    ConvertedContactId: null,
    ConvertedOpportunityId: null,
    LastModifiedDate: null,
  },
  Opportunity: {
    AccountId: null,
    Name: null,
    StageName: null,
    Amount: null,
    LastModifiedDate: null,
  },
};

export interface FixtureChange {
  entity: string;
  recordIds: string[];
  changeType?: string;
  fields?: Record<string, unknown>;
  /** Default: the names in `fields` for an UPDATE, none otherwise. */
  changedFields?: string[];
  nulledFields?: string[];
  commitUser?: string | null;
  changeOrigin?: string;
  commitTimestamp?: number;
  transactionKey?: string;
  sequenceNumber?: number;
}

export const LIGHTNING_ORIGIN = "com/salesforce/api/soap/60.0;client=SfdcInternalAPI/";

export function changeEvent(change: FixtureChange): Record<string, unknown> {
  const changeType = change.changeType ?? "UPDATE";
  const fields = change.fields ?? {};
  const commitTimestamp = change.commitTimestamp ?? Date.parse("2026-11-30T11:00:00Z");
  return {
    ChangeEventHeader: {
      entityName: change.entity,
      recordIds: change.recordIds,
      changeType,
      changeOrigin: change.changeOrigin ?? LIGHTNING_ORIGIN,
      transactionKey: change.transactionKey ?? randomUUID(),
      sequenceNumber: change.sequenceNumber ?? 1,
      commitTimestamp,
      commitNumber: commitTimestamp,
      commitUser: change.commitUser,
      nulledFields: change.nulledFields ?? [],
      diffFields: [],
      changedFields: change.changedFields ?? (changeType === "UPDATE" ? Object.keys(fields) : []),
    },
    ...(EMPTY_FIELDS[change.entity] ?? {}),
    ...fields,
  };
}

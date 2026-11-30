import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EMPTY_RECORD_ID,
  namesNoRecord,
  parseChangeEvent,
  parseRecord,
  SalesforceContractError,
  salesforceDedupeKey,
} from "../src/events.ts";
import { changeEvent, fakeId } from "../src/testing/index.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));

describe("parseChangeEvent, on events shaped like the documentation's", () => {
  it("reads a lead conversion: one transaction, ordered by sequence number", () => {
    const [opportunity, lead] = (fixture("lead-conversion") as unknown[]).map(parseChangeEvent);
    expect(opportunity?.header).toMatchObject({ changeType: "CREATE", sequenceNumber: 3 });
    expect(opportunity?.fields).toEqual({ StageName: "Prospecting" });
    expect(lead?.header.transactionKey).toBe(opportunity?.header.transactionKey);
    expect(lead?.fields).toEqual({
      Status: "Closed - Converted",
      IsConverted: true,
      ConvertedContactId: "0035f00002EztxDAAR",
      ConvertedOpportunityId: "0065f00000UloqVAAR",
    });
  });

  it("reads gap, overflow and merged events", () => {
    const gap = parseChangeEvent(fixture("gap-update"));
    expect(gap).toMatchObject({ header: { changeType: "GAP_UPDATE", changeOrigin: null } });
    expect(gap.fields).toEqual({});
    const overflow = parseChangeEvent(fixture("gap-overflow"));
    expect(overflow.header.recordIds).toEqual([EMPTY_RECORD_ID]);
    expect(namesNoRecord(EMPTY_RECORD_ID)).toBe(true);
    expect(namesNoRecord("006*")).toBe(true);
    expect(parseChangeEvent(fixture("merged-update")).header.recordIds).toHaveLength(3);
  });

  it("keeps the email apart from what may be stored, and drops every other field", () => {
    const parsed = parseChangeEvent(
      changeEvent({
        entity: "Lead",
        recordIds: [fakeId("00Q")],
        changeType: "CREATE",
        fields: {
          Email: " Ada.Quill@Example.com ",
          Name: { FirstName: "Ada", LastName: "Quill" },
          Phone: "+1 201-555-0133",
          Status: "Open - Not Contacted",
        },
      }),
    );
    expect(parsed.email).toBe("ada.quill@example.com");
    expect(parsed.fields).toEqual({ Status: "Open - Not Contacted" });
  });

  it("keeps no fields of an object it doesn't handle", () => {
    expect(parseRecord("Account", { Name: "Synthetic Freight" })).toEqual({
      fields: {},
      email: null,
    });
  });

  it("reads the header table's spelling of nulledFields too", () => {
    const event = changeEvent({ entity: "Opportunity", recordIds: [fakeId("006")] });
    const header = event.ChangeEventHeader as Record<string, unknown>;
    delete header.nulledFields;
    header.nulledfields = ["Amount"];
    expect(parseChangeEvent(event).header.nulledFields).toEqual(["Amount"]);
  });

  it("refuses a bad event, naming fields and never values", () => {
    const base = () => changeEvent({ entity: "Opportunity", recordIds: [fakeId("006")] });
    const broken = (header: Record<string, unknown>, body: Record<string, unknown> = {}) => {
      const event = base();
      Object.assign(event.ChangeEventHeader as object, header);
      return Object.assign(event, body);
    };
    for (const [payload, field] of [
      [{}, "ChangeEventHeader"],
      [broken({ changeType: "MERGE" }), "changeType"],
      [broken({ recordIds: [] }), "recordIds"],
      [broken({ transactionKey: "" }), "transactionKey"],
      [broken({ sequenceNumber: 0 }), "sequenceNumber"],
      [broken({ changedFields: ["0x400800"] }), "changedFields"],
      [broken({ changedFields: ["4-0x10"] }), "changedFields"],
      [broken({}, { Amount: "quill@example.com" }), "Amount"],
    ] as const) {
      expect(() => parseChangeEvent(payload)).toThrow(SalesforceContractError);
      expect(() => parseChangeEvent(payload)).toThrow(field);
      expect(() => parseChangeEvent(payload)).not.toThrow(/quill@/);
    }
  });
});

describe("salesforceDedupeKey", () => {
  const header = { entityName: "Opportunity", transactionKey: "tx-1", sequenceNumber: 1 };
  const org = fakeId("00D");
  const record = fakeId("006");

  it("is stable, and differs by every part of the identity", () => {
    const key = salesforceDedupeKey(org, header, record);
    expect(key).toMatch(/^sf1:[0-9a-f]{64}$/);
    expect(salesforceDedupeKey(org, { ...header }, record)).toBe(key);
    const others = [
      salesforceDedupeKey(fakeId("00D"), header, record),
      salesforceDedupeKey(org, { ...header, entityName: "Lead" }, record),
      salesforceDedupeKey(org, { ...header, transactionKey: "tx-2" }, record),
      salesforceDedupeKey(org, { ...header, sequenceNumber: 2 }, record),
      salesforceDedupeKey(org, header, fakeId("006")),
    ];
    expect(new Set([key, ...others]).size).toBe(6);
  });
});

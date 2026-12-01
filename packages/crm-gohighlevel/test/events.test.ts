import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gohighlevelDedupeKey, parseWebhook } from "../src/index.ts";
import { webhookBody } from "../src/testing/index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8");

const eventOf = (raw: string) => {
  const parsed = parseWebhook(raw);
  if (parsed.kind !== "event") throw new Error(`not an event: ${JSON.stringify(parsed)}`);
  return parsed.event;
};

describe("webhook bodies", () => {
  it("reads an opportunity event and keeps no name", () => {
    const event = eventOf(fixture("opportunity-stage-update"));
    expect(event).toMatchObject({
      type: "OpportunityStageUpdate",
      objectId: "wWhVuzqpRuOA1ZVWi4FC",
      contactId: "nmFmQEsNgz6AVpgLVUJ0",
      pipelineStageId: "e93ba61a-53b3-45e7-985a-c7732dbcdb69",
      status: "open",
      monetaryValue: 40,
      occurredAt: new Date("2026-11-30T10:00:00Z"),
      email: null,
    });
    expect(JSON.stringify(event)).not.toContain("Synthetic opportunity");
  });

  it("reads a contact event: its ID and address, nothing else about the person", () => {
    const event = eventOf(fixture("contact-create"));
    expect(event).toMatchObject({
      objectId: "nmFmQEsNgz6AVpgLVUJ0",
      contactId: "nmFmQEsNgz6AVpgLVUJ0",
      email: "synthetic.contact@example.com",
    });
    expect(JSON.stringify(event)).not.toMatch(/Synthetic Contact|2015550142/);
  });

  it("treats a missing, null or empty optional field as not sent", () => {
    const body = webhookBody({
      type: "OpportunityStatusUpdate",
      locationId: "loc",
      id: "opp",
      fields: { contactId: null, pipelineId: "", status: " Won " },
    });
    expect(eventOf(JSON.stringify(body))).toMatchObject({
      contactId: null,
      pipelineId: null,
      pipelineStageId: null,
      status: "won",
      monetaryValue: null,
    });
  });

  it("drops the types it doesn't read", () => {
    for (const type of ["OpportunityUpdate", "INSTALL", "ContactDelete", "SMS"]) {
      expect(parseWebhook(JSON.stringify({ type }))).toEqual({ kind: "ignored", type });
    }
  });

  it("says which fields are wrong without quoting them", () => {
    const body = webhookBody({ type: "ContactCreate", locationId: "loc", id: "c1" });
    const { timestamp: _, webhookId: __, ...bare } = body;
    expect(parseWebhook(JSON.stringify({ ...bare, id: "someone@example.com" }))).toEqual({
      kind: "invalid",
      issues: ["webhookId (invalid_type)", "timestamp (invalid_type)", "id (invalid_format)"],
    });
    expect(parseWebhook("{")).toEqual({ kind: "invalid", issues: ["(root) (not JSON)"] });
    expect(parseWebhook("[]").kind).toBe("invalid");
  });

  it("dedupes on the location and webhook ID alone", () => {
    const first = { locationId: "a", webhookId: "w" };
    expect(gohighlevelDedupeKey(first)).toMatch(/^ghl1:[0-9a-f]{64}$/);
    expect(gohighlevelDedupeKey({ ...first })).toBe(gohighlevelDedupeKey(first));
    expect(gohighlevelDedupeKey({ ...first, locationId: "b" })).not.toBe(
      gohighlevelDedupeKey(first),
    );
  });
});

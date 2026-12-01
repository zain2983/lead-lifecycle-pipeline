import { describe, expect, it } from "vitest";
import { CONVERSION_RECORD_QUEUE, TRIAGE_QUEUE } from "../src/queues.ts";
import { conversionJobKey, OWN_CHANGE_SOURCES, routeCrmEvent } from "../src/routing.ts";

const base = { portalId: 900000001, objectId: 610000000001, occurredAt: 1795792181733 };

const change = (subscriptionType: string, propertyName: string, changeSource?: string) =>
  routeCrmEvent({ ...base, subscriptionType, propertyName, changeSource });

describe("routeCrmEvent", () => {
  it.each(["CRM_UI", "INTEGRATION", "IMPORT", undefined])(
    "sends a contact's object.creation to triage whatever made it (changeSource %s)",
    (changeSource) => {
      expect(
        routeCrmEvent({
          ...base,
          subscriptionType: "object.creation",
          objectTypeId: "0-1",
          changeSource,
        }),
      ).toEqual({ action: "enqueue", queue: TRIAGE_QUEUE, reason: "contact created" });
    },
  );

  it("only logs a creation of another object type, or one without objectTypeId", () => {
    expect(
      routeCrmEvent({ ...base, subscriptionType: "object.creation", objectTypeId: "0-3" }).action,
    ).toBe("log_only");
    expect(routeCrmEvent({ ...base, subscriptionType: "object.creation" })).toEqual({
      action: "log_only",
      reason: "object.creation without objectTypeId: not routed",
    });
  });

  it.each([
    ["contact.propertyChange", "lifecyclestage"],
    ["contact.propertyChange", "hs_lead_status"],
    ["contact.propertyChange", "triage_disposition"],
    ["deal.propertyChange", "dealstage"],
  ])("sends %s %s to the conversion-record queue, once", (type, name) => {
    const decision = change(type, name, "CRM_UI");
    expect(decision).toMatchObject({
      action: "enqueue_conversion",
      queue: CONVERSION_RECORD_QUEUE,
      objectType: type.split(".")[0],
    });
    expect(decision).not.toHaveProperty("ownChange");
  });

  it.each(OWN_CHANGE_SOURCES)(
    "never sends a property change made by an integration (%s) back to triage",
    (source) => {
      for (const name of ["triage_disposition", "lifecyclestage", "hs_lead_status", "email"]) {
        const decision = change("contact.propertyChange", name, source);
        expect(decision).toMatchObject({
          action: name === "email" ? "log_only" : "enqueue_conversion",
          ownChange: true,
        });
        expect(decision.reason).toContain("never back to triage");
      }
    },
  );

  it("sends no property change to triage, whoever made it", () => {
    for (const source of ["CRM_UI", "IMPORT", "INTEGRATION", undefined]) {
      expect(change("contact.propertyChange", "triage_disposition", source)).toMatchObject({
        queue: CONVERSION_RECORD_QUEUE,
      });
    }
  });

  it("keys a contact's jobs by contact and a deal's by deal", () => {
    expect(conversionJobKey(1, "contact", 5)).toBe("1:5");
    expect(conversionJobKey(1, "deal", 5)).toBe("1:deal:5");
  });

  it("logs other changes and subscription types without a queue", () => {
    for (const decision of [
      change("contact.propertyChange", "email"),
      change("deal.propertyChange", "lifecyclestage"),
      routeCrmEvent({ ...base, subscriptionType: "contact.deletion" }),
      routeCrmEvent({ ...base, subscriptionType: "contact.privacyDeletion" }),
    ]) {
      expect(decision.action).toBe("log_only");
    }
  });
});

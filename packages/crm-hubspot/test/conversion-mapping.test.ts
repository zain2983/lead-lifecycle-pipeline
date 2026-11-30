import { CONVERSION_ACTIONS } from "@repo/core";
import { describe, expect, it } from "vitest";
import { type CrmChange, type MappingContext, mapCrmChange } from "../src/conversion-mapping.ts";

const context: MappingContext = {
  vertical: "b2b_saas",
  salesSimulatorSourceIds: ["5000001"],
  showedStageId: "900123",
};

const lifecycle = (value: string, changeSource?: string, sourceId?: string): CrmChange => ({
  objectType: "contact",
  propertyName: "lifecyclestage",
  propertyValue: value,
  changeSource,
  sourceId,
});
const disposition = (value: string, changeSource = "INTEGRATION"): CrmChange => ({
  objectType: "contact",
  propertyName: "triage_disposition",
  propertyValue: value,
  changeSource,
});
const deal = (value: string, changeSource = "CRM_UI"): CrmChange => ({
  objectType: "deal",
  propertyName: "dealstage",
  propertyValue: value,
  changeSource,
});

describe("mapCrmChange (docs/signal-design.md)", () => {
  it("maps a person's stage changes, by vertical", () => {
    expect(mapCrmChange(lifecycle("salesqualifiedlead", "CRM_UI"), context)).toEqual({
      type: "conversion",
      action: "sql_accepted",
      tier: "primary",
      recordedBy: "person",
    });
    const rehab = { ...context, vertical: "rehab" as const };
    for (const [change, action] of [
      [lifecycle("marketingqualifiedlead", "CRM_UI"), "qualified_call"],
      [lifecycle("salesqualifiedlead", "CRM_UI"), "verified"],
      [deal("900123"), "showed"],
      [deal("closedwon"), "admit"],
    ] as const) {
      expect(mapCrmChange(change, rehab)).toMatchObject({ action });
    }
    expect(mapCrmChange(deal("closedwon"), context)).toMatchObject({ action: "closed_won" });
  });

  it("counts the sales simulator only with its listed sourceId, and says so", () => {
    expect(
      mapCrmChange(lifecycle("salesqualifiedlead", "INTEGRATION", "5000001"), context),
    ).toMatchObject({ tier: "primary", recordedBy: "simulated_sales" });
    for (const change of [
      lifecycle("salesqualifiedlead", "INTEGRATION", "999"),
      lifecycle("salesqualifiedlead", "INTEGRATION"),
      lifecycle("salesqualifiedlead", "IMPORT", "5000001"),
      lifecycle("salesqualifiedlead"),
    ]) {
      expect(mapCrmChange(change, context).type).toBe("none");
    }
    expect(
      mapCrmChange(lifecycle("salesqualifiedlead", "INTEGRATION", "5000001"), {
        ...context,
        salesSimulatorSourceIds: [],
      }).type,
    ).toBe("none");
  });

  it("never lets a disposition be primary, and needs an approval or a mark for an API write", () => {
    expect(mapCrmChange(disposition("qualified"), context).type).toBe("none");
    expect(mapCrmChange(disposition("qualified"), { ...context, approvalRecorded: true })).toEqual({
      type: "conversion",
      action: "mql",
      tier: "secondary",
      recordedBy: "agent_approved",
    });
    expect(
      mapCrmChange(disposition("qualified"), { ...context, simulatedTriage: true }),
    ).toMatchObject({ tier: "secondary", recordedBy: "simulated_triage" });
    expect(mapCrmChange(disposition("qualified", "CRM_UI"), context)).toMatchObject({
      recordedBy: "person",
      tier: "secondary",
    });
  });

  it("names spam and duplicates as correction candidates, and everything else as nothing", () => {
    expect(mapCrmChange(disposition("spam"), context)).toEqual({
      type: "correction_candidate",
      reason: "spam",
    });
    for (const change of [
      disposition("nurture"),
      disposition("needs_review"),
      lifecycle("lead", "CRM_UI"),
      deal("appointmentscheduled"),
      { ...deal("closedwon"), objectType: "contact" as const },
    ]) {
      expect(mapCrmChange(change, context).type).toBe("none");
    }
    expect(mapCrmChange(deal("900123"), { ...context, showedStageId: null }).type).toBe("none");
  });

  it("only marks as primary what the action catalog allows", () => {
    for (const vertical of ["b2b_saas", "rehab", "clinic", "local_services"] as const) {
      for (const change of [
        lifecycle("marketingqualifiedlead", "CRM_UI"),
        lifecycle("salesqualifiedlead", "CRM_UI"),
        deal("900123"),
        deal("closedwon"),
      ]) {
        const outcome = mapCrmChange(change, { ...context, vertical });
        if (outcome.type !== "conversion") throw new Error("expected a conversion");
        expect(outcome.tier === "primary").toBe(CONVERSION_ACTIONS[outcome.action].primaryEligible);
      }
    }
  });
});

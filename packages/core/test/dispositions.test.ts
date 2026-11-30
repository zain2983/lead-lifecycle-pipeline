import { describe, expect, it } from "vitest";
import { type ConfirmationKind, DISPOSITIONS, decideDisposition } from "../src/dispositions.ts";

const decide = (
  disposition: string,
  hasEvidence = true,
  confirmation: ConfirmationKind | null = "agent_proposal_and_approval",
) => decideDisposition({ disposition, hasEvidence, confirmation }).action;

describe("the disposition map (disposition-1)", () => {
  it("is PLAN 12.1, fully confirmed by a person", () => {
    expect(DISPOSITIONS.map((d) => [d, decide(d, true, "person")])).toEqual([
      ["spam", "retract"],
      ["test", "retract"],
      ["duplicate", "investigate"],
      ["auto_disqualified", "hold"],
      ["no_show", "keep"],
      ["partial_refund", "restate"],
      ["unknown", "hold"],
    ]);
  });

  it("counts an approved agent proposal only for spam or test with evidence", () => {
    expect(decide("spam")).toBe("retract");
    expect(decide("test")).toBe("retract");
    expect(decide("partial_refund")).toBe("hold");
    expect(decide("spam", false)).toBe("hold");
    expect(decide("spam", true, null)).toBe("hold");
  });

  it("holds a label it doesn't know, and stamps the version", () => {
    expect(
      decideDisposition({ disposition: "chargeback?", hasEvidence: true, confirmation: "person" }),
    ).toMatchObject({ disposition: "unknown", action: "hold", ruleVersion: "disposition-1" });
  });
});

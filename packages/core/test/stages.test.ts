import { describe, expect, it } from "vitest";
import { stageConversion } from "../src/stages.ts";

describe("stageConversion (docs/signal-design.md, section 2)", () => {
  it("names the action by vertical, and only mql is secondary", () => {
    const stages = ["mql", "sql", "showed", "won"] as const;
    expect(stages.map((stage) => stageConversion("b2b_saas", stage).action)).toEqual([
      "mql",
      "sql_accepted",
      "showed",
      "closed_won",
    ]);
    expect(stages.map((stage) => stageConversion("rehab", stage).action)).toEqual([
      "qualified_call",
      "verified",
      "showed",
      "admit",
    ]);
    expect(stages.map((stage) => stageConversion("clinic", stage).tier)).toEqual([
      "secondary",
      "primary",
      "primary",
      "primary",
    ]);
    expect(stageConversion("b2b_saas", "won").repeatable).toBe(true);
    expect(stageConversion("b2b_saas", "sql").repeatable).toBe(false);
  });
});

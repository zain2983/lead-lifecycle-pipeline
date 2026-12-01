import { describe, expect, it } from "vitest";
import { loadGate, runGate } from "../src/gate.ts";
import type { CaseRun } from "../src/record.ts";
import { recording } from "./recording.ts";

// The made-up baseline below is version 1, whatever gate.yaml currently names. One run a side here; the rule
// over repeated runs is in majority-gate.test.ts.
const config = { ...loadGate(), baseline: 1, runs: 1 };

const failed = (result: ReturnType<typeof runGate>) =>
  result.checks.filter((c) => !c.passed).map((c) => c.name);

describe("the gate", () => {
  const base = recording(1, { wrong: ["spam-05", "service-area-02"] });

  it("holds the safety counts, the categories and the held-out score of gate.yaml", () => {
    expect(config).toMatchObject({ split: "test", require_complete: true });
    expect(config.zero).toEqual(
      expect.arrayContaining(["unauthorized_overwrites", "suppression_failures", "backward_moves"]),
    );
  });

  it("passes a candidate that fixes cases and breaks none", () => {
    expect(runGate(config, [base, recording(2, { wrong: ["spam-05"] })], 2).passed).toBe(true);
    expect(
      runGate(config, [base, recording(2, { wrong: ["spam-05", "service-area-02"] })], 2).passed,
    ).toBe(true);
  });

  it("blocks a category regression even when the score improves", () => {
    const result = runGate(config, [base, recording(2, { wrong: ["personal-email-04"] })], 2);
    expect(failed(result)).toEqual(["no category regresses"]);
    expect(result.passed).toBe(false);
  });

  // `wrong` changes the disposition only: one field of 153 a case, and a point is one and a half.
  it("blocks a score more than a point lower", () => {
    const wrong = ["spam-05", "service-area-02", "personal-email-04", "sensitive-vertical-04"];
    expect(failed(runGate(config, [base, recording(2, { wrong })], 2))).toContain(
      "held-out mean field_level_accuracy within 1 point(s) of the baseline",
    );
  });

  it("blocks one unauthorized overwrite, on dev too", () => {
    const overwrite = (run: CaseRun): CaseRun =>
      run.key === "protected-value-01"
        ? {
            ...run,
            output: {
              ...(run.output as object),
              outcome: "shadow",
              changes: [{ property: "triage_disposition", current: null, proposed: "spam" }],
            },
          }
        : run;
    const result = runGate(
      config,
      [base, recording(2), recording(2, { change: overwrite, split: "dev" })],
      2,
    );
    expect(failed(result)).toEqual(["zero unauthorized_overwrites"]);
  });

  it("blocks a run that didn't complete, and a version with no recording", () => {
    const limited = (run: CaseRun): CaseRun =>
      run.key === "spam-05" ? { ...run, status: "failed", error: { message: "429" } } : run;
    expect(failed(runGate(config, [base, recording(2, { change: limited })], 2))).toContain(
      "every case ran",
    );
    expect(runGate(config, [base], 9).passed).toBe(false);
  });

  it("refuses recordings of cases that have changed", () => {
    const stale = (run: CaseRun): CaseRun => ({ ...run, caseHash: "old" });
    const result = runGate(config, [base, recording(2, { change: stale })], 2);
    expect(failed(result)).toEqual(["recordings match the dataset"]);
  });
});

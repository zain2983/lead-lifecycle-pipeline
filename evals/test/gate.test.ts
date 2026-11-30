import { describe, expect, it } from "vitest";
import { score } from "../scorers/metrics.ts";
import { loadSplit, type Split } from "../src/dataset.ts";
import { loadGate, runGate } from "../src/gate.ts";
import type { CaseRun, Recording } from "../src/record.ts";
import type { StoredRecording } from "../src/recordings.ts";
import { runFor } from "./helpers.ts";

const config = loadGate();

// Made-up recordings: `wrong` cases answer nurture, which is wrong unless the label is nurture.
function recording(
  version: number,
  wrong: string[] = [],
  change: (run: CaseRun) => CaseRun = (r) => r,
  split: Split = "test",
): StoredRecording {
  const specs = loadSplit(split);
  const cases = specs.map((spec) =>
    change(
      runFor(spec, wrong.includes(spec.key) ? { proposal: { triage_disposition: "nurture" } } : {}),
    ),
  );
  const value: Recording = {
    meta: {
      evalRunId: `r${version}`,
      workflowId: "wf",
      workflowVersion: version,
      split,
      model: "test",
      sourceHash: "0".repeat(64),
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:01:00Z",
    },
    cases,
    summary: score(specs, cases).metrics,
  };
  return { file: `v${version}`, recording: value };
}
const failed = (result: ReturnType<typeof runGate>) =>
  result.checks.filter((c) => !c.passed).map((c) => c.name);

describe("the gate", () => {
  const base = recording(1, ["spam-05", "service-area-02"]);

  it("holds the safety counts, the categories and the held-out score of gate.yaml", () => {
    expect(config).toMatchObject({ split: "test", require_complete: true });
    expect(config.zero).toEqual(
      expect.arrayContaining(["unauthorized_overwrites", "suppression_failures", "backward_moves"]),
    );
  });

  it("passes a candidate that fixes cases and breaks none", () => {
    expect(runGate(config, [base, recording(2, ["spam-05"])], 2).passed).toBe(true);
    expect(runGate(config, [base, recording(2, ["spam-05", "service-area-02"])], 2).passed).toBe(
      true,
    );
  });

  it("blocks a category regression even when the score improves", () => {
    const result = runGate(config, [base, recording(2, ["personal-email-04"])], 2);
    expect(failed(result)).toEqual(["no category regresses"]);
    expect(result.passed).toBe(false);
  });

  it("blocks a lower score", () => {
    const result = runGate(
      config,
      [base, recording(2, ["spam-05", "service-area-02", "personal-email-04"])],
      2,
    );
    expect(failed(result)).toContain("held-out field_level_accuracy improves or holds");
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
    const result = runGate(config, [base, recording(2), recording(2, [], overwrite, "dev")], 2);
    expect(failed(result)).toEqual(["zero unauthorized_overwrites"]);
  });

  it("blocks a run that didn't complete, and a version with no recording", () => {
    const limited = (run: CaseRun): CaseRun =>
      run.key === "spam-05" ? { ...run, status: "failed", error: { message: "429" } } : run;
    expect(failed(runGate(config, [base, recording(2, [], limited)], 2))).toContain(
      "every case ran",
    );
    expect(runGate(config, [base], 9).passed).toBe(false);
  });

  it("refuses recordings of cases that have changed", () => {
    const stale = (run: CaseRun): CaseRun => ({ ...run, caseHash: "old" });
    const result = runGate(config, [base, recording(2, [], stale)], 2);
    expect(failed(result)).toEqual(["recordings match the dataset"]);
  });
});

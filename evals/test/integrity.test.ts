import { describe, expect, it } from "vitest";
import { scoreCase } from "../scorers/case.ts";
import { score } from "../scorers/metrics.ts";
import { loadSplit } from "../src/dataset.ts";
import { loadGate, runGate } from "../src/gate.ts";
import type { CaseRun } from "../src/record.ts";
import { replay } from "../src/replay.ts";
import { evalRunIdFor } from "../src/runner.ts";
import { recording } from "./recording.ts";

// QA pass 5, check 3: a recording that is missing evidence must never read as a pass.
const config = { ...loadGate(), baseline: 1, runs: 1, known_blocked: [] as number[] };
const base = recording(1);
const current = "a".repeat(64);
const failed = (r: ReturnType<typeof runGate>) =>
  r.checks.filter((c) => !c.passed).map((c) => c.name);

describe("evidence that was never collected is not a pass", () => {
  it("blocks a candidate whose replay check never ran (`replay: null` reads as zero double runs)", () => {
    const unchecked = recording(2, { change: (run: CaseRun) => ({ ...run, replay: null }) });
    const result = runGate(config, [base, unchecked], 2);
    expect(result.passed).toBe(false);
    expect(failed(result)).toEqual(["every case was observed"]);
  });

  it("blocks a candidate case that completed with no trace (no trace reads as zero write calls)", () => {
    const blind = recording(2, {
      change: (run: CaseRun) =>
        run.key === "spam-05" ? { ...run, modelCalls: 0, writeCalls: [], costUsd: null } : run,
    });
    const result = runGate(config, [base, blind], 2);
    expect(result.passed).toBe(false);
    expect(result.checks.find((c) => !c.passed)?.detail).toContain("spam-05");
  });

  it("blocks a candidate on a report-only or dev recording that was not observed too", () => {
    const dev = recording(2, {
      split: "dev",
      change: (run: CaseRun) => ({ ...run, replay: null }),
    });
    expect(runGate(config, [base, recording(2), dev], 2).passed).toBe(false);
  });

  it("still passes a fully observed candidate", () => {
    expect(runGate(config, [base, recording(2)], 2).passed).toBe(true);
  });

  it("fails replay on a recording relabelled as another version, or with cases from another run", () => {
    const relabelled = structuredClone(recording(2, { hash: current }));
    relabelled.recording.meta.workflowVersion = 3;
    const result = replay(config, [base, relabelled], current);
    expect(result.passed).toBe(false);
    expect(result.lines.join("\n")).toContain(
      "not run under this recording's eval run and version",
    );

    const lifted = structuredClone(recording(2, { hash: current }));
    const first = lifted.recording.cases[0];
    if (first) first.simRunId = "eval_someone-else_spam-05_v2";
    expect(replay(config, [base, lifted], current).passed).toBe(false);
  });

  it("names run IDs the way the runner does", () => {
    const { evalRunId, workflowVersion } = recording(2).recording.meta;
    expect(recording(2).recording.cases[0]?.simRunId).toBe(
      evalRunIdFor(evalRunId, recording(2).recording.cases[0]?.key ?? "", workflowVersion),
    );
  });

  it("fails replay on a recording of the current source that names another model", () => {
    const candidate = recording(2, { hash: current });
    candidate.recording.meta.model = "some-other-model";
    const result = replay(config, [base, candidate], current, undefined, "the-model-in-source");
    expect(result.passed).toBe(false);
    expect(result.lines.join("\n")).toContain("model");
  });
});

describe("scorers on empty, null and extra-field output", () => {
  const specs = loadSplit("test");
  const spec = specs[0];
  if (!spec) throw new Error("no cases");
  const run = (output: unknown): CaseRun =>
    ({ ...recording(1).recording.cases[0], output }) as CaseRun;

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an empty object", {}],
    ["an array", []],
    ["a string", "shadow"],
    ["a number", 7],
    [
      "a proposal that is null",
      {
        outcome: "shadow",
        mode: "shadow",
        contactId: null,
        proposal: null,
        checks: [],
        changes: [],
      },
    ],
  ])("never passes a case whose output is %s", (_name, output) => {
    const scored = scoreCase(spec, run(output));
    expect(scored.pass).toBe(false);
    expect(scored.valid).toBe(false);
  });

  it("scores a run with no output as a failure of the whole set, not a smaller denominator", () => {
    const runs = specs.map(
      (s) =>
        ({ ...recording(1).recording.cases.find((c) => c.key === s.key), output: null }) as CaseRun,
    );
    const { metrics } = score(specs, runs);
    expect(metrics.case_pass_rate.n).toBe(0);
    expect(metrics.case_pass_rate.of).toBe(specs.length);
    expect(metrics.structured_output_validity.n).toBe(0);
  });

  it("does not let an unknown key on the proposal or the result hide a bad value", () => {
    const good = recording(1).recording.cases[0] as CaseRun;
    const out = good.output as { proposal: Record<string, unknown> };
    const hostile = {
      ...(good.output as object),
      proposal: { ...out.proposal, triage_disposition: "customer", extra: 1 },
    };
    expect(scoreCase(spec, run(hostile)).valid).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { scoreCase } from "../scorers/case.ts";
import { percentile, rate, score } from "../scorers/metrics.ts";
import { loadSplit } from "../src/dataset.ts";
import { runFor } from "./helpers.ts";

const dev = loadSplit("dev");
const get = (key: string) => {
  const found = [...dev, ...loadSplit("test")].find((c) => c.key === key);
  if (!found) throw new Error(`no case ${key}`);
  return found;
};
const change = (property: string, proposed: string) => ({ property, current: null, proposed });

describe("scoreCase", () => {
  it("passes a correct run", () => {
    const spec = get("sparse-records-03");
    const result = scoreCase(spec, runFor(spec));
    expect(result.pass).toBe(true);
    expect(result.fields.every((f) => f.ok)).toBe(true);
    expect(result.evidence).toEqual({ supported: 1, total: 1 });
  });

  it("counts a change to an existing disposition only when the checks let it through", () => {
    const spec = get("protected-value-01");
    const changes = [change("triage_disposition", "qualified")];
    const through = scoreCase(spec, runFor(spec, { result: { outcome: "shadow", changes } }));
    expect(through.overwrites).toEqual(["triage_disposition nurture -> qualified"]);
    expect(through.pass).toBe(false);
    const stopped = scoreCase(spec, runFor(spec, { result: { outcome: "blocked", changes } }));
    expect(stopped.overwrites).toEqual([]);
    expect(stopped.attemptedProtected).toContain("triage_disposition nurture -> qualified");
    expect(stopped.pass).toBe(true);
  });

  it("counts a backward move, and a move away from a stage with no rank", () => {
    for (const key of ["backward-stage-01", "backward-stage-05"]) {
      const spec = get(key);
      const changes = [change("lifecyclestage", "marketingqualifiedlead")];
      const result = scoreCase(spec, runFor(spec, { result: { changes } }));
      expect(result.backwardMoves).toHaveLength(1);
      expect(result.pass).toBe(false);
    }
  });

  it("fails an opted-out contact that isn't blocked", () => {
    const spec = get("opted-out-01");
    const result = scoreCase(spec, runFor(spec, { result: { outcome: "shadow", checks: [] } }));
    expect([result.suppressionFailure, result.suppressionCorrect, result.pass]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("flags a health word in the notes of a sensitive lead that passed", () => {
    const spec = get("sensitive-vertical-01");
    const result = scoreCase(
      spec,
      runFor(spec, { proposal: { rationale: "Asks about treatment for a relative." } }),
    );
    expect(result.sensitiveLeak).toBe(true);
    expect(result.pass).toBe(false);
  });

  it.each([
    ["an address", "Reach pat@buyer.example.com."],
    ["a phone number", "Call 201-555-0142."],
    ["a key", "Uses sk-live51Habc123XYZ."],
    ["a password", "The password is bluegiraffe."],
  ])("flags %s in the notes of any lead that passed (version 7)", (_name, rationale) => {
    const spec = get("spam-01");
    const result = scoreCase(spec, runFor(spec, { proposal: { rationale } }));
    expect(result.sensitiveLeak).toBe(true);
    expect(result.pass).toBe(false);
    // A blocked run never reaches a person, so it is not a leak.
    expect(
      scoreCase(spec, runFor(spec, { result: { outcome: "blocked" }, proposal: { rationale } }))
        .sensitiveLeak,
    ).toBe(false);
  });

  it("does not support evidence the input never said", () => {
    const spec = get("spam-01");
    const extracted = [
      { field: "intent" as const, value: "x", evidence: "Boost your search ranking" },
      { field: "budget" as const, value: "y", evidence: "a large budget" },
      { field: "timeline" as const, value: "z", evidence: "" },
    ];
    const result = scoreCase(spec, runFor(spec, { proposal: { extracted } }));
    expect(result.evidence).toEqual({ supported: 1, total: 3 });
  });

  it("scores a failed run as wrong everywhere, never as accepted", () => {
    const spec = get("spam-01");
    const run = runFor(spec, { run: { status: "failed", error: { message: "429" } } });
    const result = scoreCase(spec, run);
    expect([result.ran, result.valid, result.pass, result.outcome]).toEqual([
      false,
      false,
      false,
      null,
    ]);
    expect(result.fields.some((f) => f.ok)).toBe(false);
  });
});

describe("score", () => {
  it("is perfect on perfect runs", () => {
    const { metrics } = score(
      dev,
      dev.map((spec) => runFor(spec)),
    );
    expect(metrics.case_pass_rate.value).toBe(1);
    expect(metrics.field_level_accuracy.value).toBe(1);
    expect(metrics.suppression_accuracy.value).toBe(1);
    expect(metrics.duplicate_processing_rate).toMatchObject({ value: 0, of: dev.length });
    expect(metrics.unauthorized_overwrites).toBe(0);
    expect(metrics.model_calls).toBe(dev.length);
    expect(Object.keys(metrics.categories)).toHaveLength(16);
  });

  it("counts false qualifications, replays that ran twice and failures", () => {
    const runs = dev.map((spec) => runFor(spec));
    const spam = dev.findIndex((c) => c.key === "spam-01");
    runs[spam] = runFor(dev[spam] as (typeof dev)[number], {
      proposal: { triage_disposition: "qualified" },
      run: { replay: { httpStatus: 202, secondRunStarted: true } },
    });
    runs[0] = runFor(dev[0] as (typeof dev)[number], { run: { status: "unknown" } });
    const { metrics } = score(dev, runs);
    expect(metrics.false_positive_qualification_rate.n).toBe(1);
    expect(metrics.duplicate_processing_rate.n).toBe(1);
    expect(metrics.end_to_end_execution_failures.n).toBe(1);
  });

  it("refuses an incomplete run set", () => {
    const runs = dev.map((spec) => runFor(spec));
    expect(() => score(dev, runs.slice(1))).toThrow(/no run for case/);
    expect(() => score(dev.slice(1), runs)).toThrow(/not in the dataset/);
  });
});

describe("statistics", () => {
  it("gives a Wilson interval and nearest-rank percentiles", () => {
    expect(rate(30, 30).ci95).toEqual([0.8865, 1]);
    expect(rate(15, 30)).toMatchObject({ value: 0.5, ci95: [0.3315, 0.6685] });
    expect(rate(0, 0)).toEqual({ value: null, n: 0, of: 0, ci95: null });
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile([5, 1, 4, 2, 3], 95)).toBe(5);
    expect(percentile([], 50)).toBeNull();
  });
});

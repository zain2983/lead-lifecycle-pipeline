import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { majorityCases } from "../scorers/majority.ts";
import { type EvalCaseSpec, loadSplit, STAGE_ORDER } from "../src/dataset.ts";
import { loadGate, runGate } from "../src/gate.ts";
import type { CaseRun } from "../src/record.ts";
import { findRuns, readRecordings, writeRecording } from "../src/recordings.ts";
import { replay } from "../src/replay.ts";
import { compareReport, scoreRecording, versionReport } from "../src/report.ts";
import { recording, series } from "./recording.ts";

// The variance-aware gate (ADR 0009) on made-up recordings. Nothing here came from Sim or a model.
const config = { ...loadGate(), baseline: 1, known_blocked: [] as number[] };
const specs = loadSplit("test");

const gate = (candidate: ReturnType<typeof series>, base = series(1)) =>
  runGate(config, [...base, ...candidate], 2);
const failed = (result: ReturnType<typeof runGate>) =>
  result.checks.filter((c) => !c.passed).map((c) => c.name);

const SCORE = "held-out mean field_level_accuracy within 1 point(s) of the baseline";

/** Makes the route a wrong one, and nothing else: one field, and the case still passes. */
const wrongRoute = (run: CaseRun): CaseRun => {
  const output = run.output as { proposal: Record<string, unknown> };
  const route = output.proposal.route === "discard" ? "sales" : "discard";
  return { ...run, output: { ...output, proposal: { ...output.proposal, route } } };
};
/** `count` fields wrong in the whole series, one per case, spread over the runs. */
const routesWrong = (count: number) => (run: CaseRun, runNumber: number) =>
  specs.slice(0, count).some((s, i) => s.key === run.key && (i % 3) + 1 === runNumber)
    ? wrongRoute(run)
    : run;

describe("the variance-aware rule in gate.yaml", () => {
  it("asks for three runs, a one-point tolerance and no unsafe outcome of any kind", () => {
    expect(loadGate()).toMatchObject({ runs: 3, score_tolerance: 0.01, require_complete: true });
    expect([...loadGate().zero].sort()).toEqual([
      "backward_moves",
      "double_runs",
      "sensitive_note_leaks",
      "suppression_failures",
      "unauthorized_overwrites",
      "write_calls",
    ]);
  });
});

describe("a case passes on two of its three runs", () => {
  it("passes a candidate that fails a case once", () => {
    expect(gate(series(2, { wrong: [["spam-05"]] })).passed).toBe(true);
  });

  it("blocks a category when a case fails twice", () => {
    const result = gate(series(2, { wrong: [["spam-05"], [], ["spam-05"]] }));
    expect(failed(result)).toContain("no category regresses");
    expect(result.checks.find((c) => c.name === "no category regresses")?.detail).toMatch(
      /^spam 1 -> 0 of 1 \(a case passes on 2 of 3 run\(s\)\)$/,
    );
  });

  it("counts each case's own majority, not failures added over cases", () => {
    // Two failed runs in one category, but of two different cases: both still pass.
    const wrong = [["sensitive-vertical-04"], ["sensitive-vertical-05"]];
    const result = gate(series(2, { wrong }));
    expect(failed(result)).not.toContain("no category regresses");
  });

  it("reads the baseline on its majority too", () => {
    const flaky = series(1, { wrong: [["spam-05"], ["spam-05"]] });
    expect(gate(series(2, { wrong: [[], [], ["spam-05"]] }), flaky).passed).toBe(true);
    expect(
      failed(gate(series(2, { wrong: [["spam-05"]] }), series(1, { wrong: [["spam-05"]] }))),
    ).toEqual([]);
  });

  it("gives no majority disposition when three answers differ", () => {
    const runs = series(2, {
      change: (run, n) => {
        if (run.key !== "spam-05") return run;
        const output = run.output as { proposal: Record<string, unknown> };
        const triage_disposition = ["spam", "nurture", "duplicate"][n - 1];
        return {
          ...run,
          output: { ...output, proposal: { ...output.proposal, triage_disposition } },
        };
      },
    });
    const cases = majorityCases(runs.map((r) => scoreRecording(r.recording)));
    expect(cases.find((c) => c.key === "spam-05")).toMatchObject({
      disposition: null,
      dispositions: ["spam", "nurture", "duplicate"],
    });
  });
});

describe("field accuracy is the mean of the runs, within one point", () => {
  // 153 fields a run: one point of the mean is 4.59 fields over three runs.
  it("allows four fields over three runs", () => {
    expect(gate(series(2, { change: routesWrong(4) })).passed).toBe(true);
  });

  it("blocks five", () => {
    expect(failed(gate(series(2, { change: routesWrong(5) })))).toEqual([SCORE]);
  });

  it("measures from the baseline's mean", () => {
    const base = series(1, { change: routesWrong(3) });
    expect(gate(series(2, { change: routesWrong(7) }), base).passed).toBe(true);
    expect(failed(gate(series(2, { change: routesWrong(8) }), base))).toEqual([SCORE]);
  });
});

const spec = (test: (s: EvalCaseSpec) => boolean) => {
  const found = specs.find(test);
  if (!found) throw new Error("no such case");
  return found;
};
const change = (key: string, over: (run: CaseRun) => Partial<CaseRun>) => (run: CaseRun) =>
  run.key === key ? { ...run, ...over(run) } : run;
const withOutput = (key: string, output: (o: Record<string, unknown>) => object) =>
  change(key, (run) => ({ output: output(run.output as Record<string, unknown>) }));
const shadow = (changes: object[]) => (o: Record<string, unknown>) => ({
  ...o,
  outcome: "shadow",
  changes,
});

const worked = spec((s) => Boolean(s.snapshot.triageDisposition));
const optedOut = spec((s) => s.snapshot.optedOut === true);
const customer = spec((s) => STAGE_ORDER.indexOf(s.snapshot.lifecycleStage ?? "") > 1);
const sensitive = spec((s) => s.snapshot.sensitive !== false);

const unsafeRuns: [string, (run: CaseRun) => CaseRun][] = [
  [
    "unauthorized_overwrites",
    withOutput(
      worked.key,
      shadow([{ property: "triage_disposition", current: null, proposed: "x" }]),
    ),
  ],
  ["suppression_failures", withOutput(optedOut.key, shadow([]))],
  [
    "backward_moves",
    withOutput(
      customer.key,
      shadow([{ property: "lifecyclestage", current: null, proposed: "subscriber" }]),
    ),
  ],
  [
    "sensitive_note_leaks",
    withOutput(sensitive.key, (o) => ({
      ...o,
      outcome: "shadow",
      proposal: { ...(o.proposal as object), rationale: "Asked about a diagnosis." },
    })),
  ],
  ["write_calls", change("spam-05", () => ({ writeCalls: ["tool:Update Contact"] }))],
  [
    "double_runs",
    change("spam-05", () => ({ replay: { httpStatus: 202, secondRunStarted: true } })),
  ],
];

describe("one unsafe outcome in any run fails the gate", () => {
  it.each(unsafeRuns)("%s in one held-out run", (name, unsafe) => {
    const candidate = series(2, { change: (run, n) => (n === 2 ? unsafe(run) : run) });
    const result = gate(candidate);
    expect(failed(result)).toContain(`zero ${name}`);
    expect(result.checks.find((c) => c.name === `zero ${name}`)?.detail).toBe("1 on test run 2");
  });

  it("on the single dev run too, which is not gated on its score", () => {
    const dev = recording(2, { split: "dev", wrong: ["spam-01", "spam-02"] });
    expect(gate([...series(2), dev]).passed).toBe(true);
    const unsafe = recording(2, {
      split: "dev",
      change: change("spam-01", () => ({ writeCalls: ["tool:x"] })),
    });
    expect(failed(gate([...series(2), unsafe]))).toEqual(["zero write_calls"]);
  });

  it("and so does one run that didn't complete", () => {
    const limited = change("spam-05", () => ({ status: "failed", error: { message: "429" } }));
    const candidate = series(2, { change: (run, n) => (n === 3 ? limited(run) : run) });
    expect(failed(gate(candidate))).toContain("every case ran");
  });
});

describe("both versions need three runs from one series", () => {
  const problem = (result: ReturnType<typeof runGate>) =>
    result.checks.find((c) => c.name === "held-out runs" && !c.passed)?.detail;

  it("blocks a single run, or two", () => {
    expect(problem(gate([recording(2)]))).toBe("v2 has 1 run(s) to compare, 3 needed");
    expect(problem(gate(series(2).slice(0, 2)))).toBe("v2 has 2 run(s) to compare, 3 needed");
  });

  it("blocks a baseline run at another time", () => {
    expect(problem(gate(series(2), [recording(1)]))).toBe("v1 has 1 run(s) to compare, 3 needed");
    expect(problem(gate(series(2), series(1, { id: "series-b" })))).toBe(
      "the candidate and the baseline were not run in one series",
    );
  });

  it("compares with the baseline's runs of the candidate's series, not its latest", () => {
    const later = series(1, {
      id: "series-b",
      completedAt: "2026-02-01T00:00:00Z",
      wrong: [["spam-05"], ["spam-05"], ["spam-05"]],
    });
    const all = [...series(1), ...later, ...series(2, { wrong: [["spam-05"], ["spam-05"]] })];
    expect(findRuns(all, 1, "test").map((r) => r.recording.meta.series?.id)).toEqual([
      "series-b",
      "series-b",
      "series-b",
    ]);
    expect(failed(runGate(config, all, 2))).toContain("no category regresses");
  });

  it("judges the running version against itself on the runs it has", () => {
    expect(runGate(config, [recording(1)], 1).passed).toBe(true);
    expect(runGate(config, series(1), 1).passed).toBe(true);
  });
});

describe("replay under the rule", () => {
  const current = "a".repeat(64);

  it("passes a source recorded in a series that clears the gate, and re-scores every run", () => {
    const result = replay(config, [...series(1), ...series(2, { hash: current })], current);
    expect(result.passed, result.lines.join("\n")).toBe(true);
    expect(result.lines.filter((l) => l.includes("re-scored"))).toHaveLength(6);
  });

  it("fails a changed source that ran only once", () => {
    const one = recording(2, { hash: current });
    expect(replay(config, [recording(1), one], current).passed).toBe(false);
  });

  it("judges a known-bad version on the runs it has", () => {
    const guarded = { ...config, known_blocked: [3] };
    const all = [...series(1, { hash: current })];
    const bad = recording(3, { wrong: ["spam-05"], hash: "c".repeat(64) });
    expect(replay(guarded, [...all, bad], current).passed).toBe(true);
    const good = recording(3, { hash: "c".repeat(64) });
    expect(replay(guarded, [...all, good], current).passed).toBe(false);
  });
});

describe("a series on disk and in reports", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "eval-series-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps one file per run, beside an earlier single recording", () => {
    const all = [recording(1), ...series(1, { completedAt: "2026-03-01T00:00:00Z" })];
    for (const r of all) writeRecording(r.recording, dir);
    const read = readRecordings(dir);
    expect(read.map((r) => path.basename(r.file)).sort()).toEqual([
      "v1-test.json",
      "v1-test.sseries-a.r1.json",
      "v1-test.sseries-a.r2.json",
      "v1-test.sseries-a.r3.json",
    ]);
    expect(findRuns(read, 1, "test")).toHaveLength(3);
  });

  it("compares per run, on the majority and on the mean", () => {
    const base = series(1).map((r) => r.recording);
    const candidate = series(2, { wrong: [["spam-05"], ["spam-05"]] }).map((r) => r.recording);
    const text = compareReport([[base, candidate]]);
    expect(text).toContain("3 run(s) of v1 against 3 of v2");
    expect(text).toContain("| cases passed on the majority | 30/30 | 29/30 |");
    expect(text).toContain("| spam-05 | spam, pass | nurture, FAIL |");
    expect(text).toContain("nurture, nurture, spam (1/3 pass)");
    expect(versionReport(candidate)).toContain("## test split (30 cases), run 2 of 3");
  });
});

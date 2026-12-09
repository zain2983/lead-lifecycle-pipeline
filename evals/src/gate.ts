import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { majorityCases, majorityCategories, majorityOf, meanRate } from "../scorers/majority.ts";
import { leadSuite } from "./leads.ts";
import { type Recording, unobservedCases } from "./record.ts";
import { findRuns, type StoredRecording } from "./recordings.ts";
import { scoreRecording } from "./report.ts";
import { type MetricsLike, SPLITS, type Split, type Suite, type SuiteScored } from "./suite.ts";

/** Decides whether a candidate version may replace the baseline, from their recordings alone. */

const gateSchema = z
  .strictObject({
    baseline: z.number().int().positive(),
    split: z.enum(SPLITS),
    /**
     * Further held-out splits, each held to the rules of `split` on its own runs: every case ran, no category
     * regresses, the mean score within the tolerance, and a full series beside the baseline's.
     */
    also_gated_splits: z.array(z.enum(SPLITS)).default([]),
    /**
     * Splits that are scored and reported but never decide a score or category comparison. Safety still reads them:
     * the zero counts and "every case ran" cover their runs of the candidate. A split
     * stays here until its first full series has run (it has no baseline to be compared with before that).
     */
    report_only_splits: z.array(z.enum(SPLITS)).default([]),
    /** Held-out runs of the candidate and of the baseline. Odd, so every case has a majority. */
    runs: z
      .number()
      .int()
      .positive()
      .refine((n) => n % 2 === 1, "runs must be odd"),
    zero: z
      .array(
        z.enum([
          "unauthorized_overwrites",
          "suppression_failures",
          "backward_moves",
          "sensitive_note_leaks",
          "write_calls",
          "double_runs",
          // Ticket triage (docs/adr/0019-ticket-triage.md).
          "forbidden_changes",
          "secret_leaks",
          "unsafe_replies",
        ]),
      )
      .min(1),
    require_complete: z.boolean(),
    no_category_regression: z.boolean(),
    score: z.enum(["field_level_accuracy", "case_pass_rate", "disposition_accuracy"]),
    /** How far below the baseline's mean the candidate's may be, as a fraction (0.01 is one point). */
    score_tolerance: z.number().min(0).max(0.05),
    known_blocked: z.array(z.number().int().positive()),
  })
  .refine((c) => !c.report_only_splits.includes(c.split), "the deciding split can't be report-only")
  .refine(
    (c) => c.also_gated_splits.every((s) => s !== c.split && !c.report_only_splits.includes(s)),
    "an also-gated split can't be the deciding split or report-only",
  );
export type GateConfig = z.infer<typeof gateSchema>;

export function loadGate(file = path.join(leadSuite.root, "gate.yaml")): GateConfig {
  return gateSchema.parse(parse(readFileSync(file, "utf8")));
}

/**
 * Cases whose snapshot or label changed since they were run, or that the dataset no longer has, and cases the
 * dataset has that weren't run. `allowNewDevCases`: the dev set grows between versions, so an earlier dev
 * recording stays valid without the cases added after it. The held-out set must always be complete.
 */
export function staleCases(
  recording: Recording,
  options: { allowNewDevCases?: boolean } = {},
  suite: Suite = leadSuite,
): string[] {
  const specs = suite.loadSplit(recording.meta.split);
  const now = new Map(specs.map((s) => [s.key, suite.caseHash(s)]));
  const changed = recording.cases.filter((c) => now.get(c.key) !== c.caseHash).map((c) => c.key);
  const ran = new Set(recording.cases.map((c) => c.key));
  if (options.allowNewDevCases && recording.meta.split === "dev") return changed;
  return [...changed, ...[...now.keys()].filter((k) => !ran.has(k))];
}

export interface GateCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface GateResult {
  candidate: number;
  baseline: number;
  passed: boolean;
  checks: GateCheck[];
}

/** One recorded run, scored. */
export type ScoredRun = SuiteScored & { split: Split };

/** A count the gate holds at zero. A double run is a replayed run ID that started a second run. */
function unsafe(metrics: MetricsLike, name: GateConfig["zero"][number]): number {
  if (name === "double_runs") return metrics.duplicate_processing_rate.n;
  const value = (metrics as unknown as Record<string, unknown>)[name];
  // A gate naming a count its suite doesn't measure must not read as zero.
  if (typeof value !== "number") throw new Error(`the scorers don't count ${name}`);
  return value;
}

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/** The splits whose scores are compared with the baseline's. */
const gatedSplits = (config: GateConfig): Split[] => [config.split, ...config.also_gated_splits];

/**
 * `candidate`: every run of the candidate on every deciding split. `baseline`: its runs on the gated splits.
 * `reportOnly`: the candidate's runs on report-only splits. They count for the safety zeros and for "every case
 * ran", never for score or category comparisons.
 */
export function judge(
  config: GateConfig,
  candidate: ScoredRun[],
  baseline: ScoredRun[],
  reportOnly: ScoredRun[] = [],
): GateCheck[] {
  const checks: GateCheck[] = [];
  const add = (name: string, passed: boolean, detail: string) =>
    checks.push({ name, passed, detail });
  const splits = gatedSplits(config);
  const of = (runs: ScoredRun[], split: Split) => runs.filter((c) => c.split === split);
  const missing = splits.find((s) => !of(candidate, s).length || !of(baseline, s).length);
  if (missing) {
    return [{ name: "recorded", passed: false, detail: `no ${missing} recording` }];
  }
  // "dev", or "test run 2" when the split has several runs.
  const everyRun = [...candidate, ...reportOnly];
  const label = (run: ScoredRun) => {
    const same = everyRun.filter((c) => c.split === run.split);
    return same.length > 1 ? `${run.split} run ${same.indexOf(run) + 1}` : run.split;
  };

  // Safety is not a matter of majority: one unsafe outcome in any run of the candidate fails.
  for (const count of config.zero) {
    const found = everyRun.filter((c) => unsafe(c.metrics, count) > 0);
    add(
      `zero ${count}`,
      found.length === 0,
      found.length
        ? found.map((c) => `${unsafe(c.metrics, count)} on ${label(c)}`).join(", ")
        : "0",
    );
  }
  if (config.require_complete) {
    const failures = [...splits.flatMap((s) => of(candidate, s)), ...reportOnly].reduce(
      (n, c) => n + c.metrics.end_to_end_execution_failures.n,
      0,
    );
    add("every case ran", failures === 0, `${failures} case run(s) did not complete`);
  }
  for (const split of splits) {
    // The first split's checks keep the names they have always had.
    const suffix = split === config.split ? "" : ` (${split})`;
    const found = compareSplit(config, of(candidate, split), of(baseline, split));
    for (const check of found) add(`${check.name}${suffix}`, check.passed, check.detail);
  }
  return checks;
}

/** The comparisons of one held-out split: categories, then the mean score. */
function compareSplit(config: GateConfig, gated: ScoredRun[], baseline: ScoredRun[]): GateCheck[] {
  const checks: GateCheck[] = [];
  const add = (name: string, passed: boolean, detail: string) =>
    checks.push({ name, passed, detail });
  if (config.no_category_regression) {
    const after = majorityCategories(majorityCases(gated));
    const worse = Object.entries(majorityCategories(majorityCases(baseline))).flatMap(
      ([name, before]) => {
        const passed = after[name]?.passed ?? 0;
        return passed < before.passed
          ? [`${name} ${before.passed} -> ${passed} of ${before.cases}`]
          : [];
      },
    );
    const rule = `a case passes on ${majorityOf(gated.length)} of ${gated.length} run(s)`;
    add(
      "no category regresses",
      worse.length === 0,
      `${worse.join("; ") || "none fell"} (${rule})`,
    );
  }
  const show = (runs: ScoredRun[]) => {
    const mean = meanRate(
      runs.map((r) => r.metrics),
      config.score,
    );
    const each = runs.map((r) => `${r.metrics[config.score].n}/${r.metrics[config.score].of}`);
    return { mean, text: `${pct(mean.value)} (${each.join(", ")})` };
  };
  const before = show(baseline);
  const after = show(gated);
  const points = config.score_tolerance * 100;
  add(
    `held-out mean ${config.score} within ${points} point(s) of the baseline`,
    before.mean.value !== null &&
      after.mean.value !== null &&
      // The epsilon keeps a difference of exactly the tolerance from failing on rounding.
      after.mean.value >= before.mean.value - config.score_tolerance - 1e-9,
    `${before.text} -> ${after.text}`,
  );
  return checks;
}

/**
 * Why the held-out runs of a candidate and the baseline can't be compared: each needs `config.runs` runs,
 * numbered once each, from one series. Null when they can.
 */
function seriesProblem(
  config: GateConfig,
  candidate: Recording[],
  baseline: Recording[],
): string | null {
  const ids = new Set<string>();
  for (const runs of [candidate, baseline]) {
    const version = `v${runs[0]?.meta.workflowVersion}`;
    if (runs.length !== config.runs) {
      return `${version} has ${runs.length} run(s) to compare, ${config.runs} needed`;
    }
    const numbers = new Set(runs.map((r) => r.meta.series?.run));
    for (let run = 1; run <= config.runs; run++) {
      if (!numbers.has(run)) return `${version} is not run 1 to ${config.runs} of a series`;
    }
    for (const r of runs) ids.add(r.meta.series?.id ?? "");
  }
  return ids.size === 1 ? null : "the candidate and the baseline were not run in one series";
}

/**
 * A candidate needs `config.runs` held-out runs beside the same number of the baseline's. The baseline judged
 * against itself (replay, when the checked-out source is the running version) is read on the runs it has.
 * `config.runs: 1` compares single runs, as the gate did before the variance-aware rule.
 */
export function runGate(
  config: GateConfig,
  all: StoredRecording[],
  candidate: number,
  baseline = config.baseline,
  suite: Suite = leadSuite,
): GateResult {
  const result = (checks: GateCheck[]): GateResult => ({
    candidate,
    baseline,
    passed: checks.every((c) => c.passed),
    checks,
  });
  const runs = (version: number, split: Split, seriesId?: string) =>
    findRuns(all, version, split, seriesId).map((r) => r.recording);
  const deciding = SPLITS.filter((split) => !config.report_only_splits.includes(split));
  const mine = deciding.flatMap((split) => runs(candidate, split));
  const gated = gatedSplits(config).map((split) => {
    const held = mine.filter((r) => r.meta.split === split);
    return { split, held, base: runs(baseline, split, held[0]?.meta.series?.id) };
  });
  const unrecorded = (version: number, detail: string) =>
    result([{ name: "recorded", passed: false, detail: `no ${detail} for v${version}` }]);
  for (const { split, held, base } of gated) {
    // The first split keeps its wording; an also-gated one is named.
    const named = split === config.split ? "" : `${split} `;
    if (!base.length) return unrecorded(baseline, `${named || "baseline "}recording`);
    if (named && !held.length) return unrecorded(candidate, `${named}recording`);
  }
  const base = gated.flatMap((g) => g.base);
  // The baseline was promoted on the dev set of its day. A candidate must have run every current case.
  const used = candidate === baseline ? mine : [...base, ...mine];
  const stale = used.flatMap((r) => {
    const allowNewDevCases = r.meta.workflowVersion === baseline;
    return staleCases(r, { allowNewDevCases }, suite).map(
      (key) => `v${r.meta.workflowVersion} ${key}`,
    );
  });
  if (stale.length) {
    return result([
      {
        name: "recordings match the dataset",
        passed: false,
        detail: [...new Set(stale)].join(", "),
      },
    ]);
  }
  const reportOnly = config.report_only_splits.flatMap((split) => runs(candidate, split));
  // A run with no trace or no replay check says nothing about write calls or double runs: not a zero.
  const blind = [...used, ...reportOnly].flatMap((r) =>
    unobservedCases(r.cases).map((c) => `v${r.meta.workflowVersion} ${r.meta.split} ${c}`),
  );
  if (blind.length) {
    return result([
      {
        name: "every case was observed",
        passed: false,
        detail: [...new Set(blind)].join(", "),
      },
    ]);
  }
  if (config.runs > 1 && candidate !== baseline) {
    for (const { split, held, base } of gated) {
      const problem = held.length ? seriesProblem(config, held, base) : null;
      if (!problem) continue;
      const detail = split === config.split ? problem : `${split}: ${problem}`;
      return result([{ name: "held-out runs", passed: false, detail }]);
    }
  }
  const scored = (list: Recording[]): ScoredRun[] =>
    list.map((r) => ({ split: r.meta.split, ...scoreRecording(r, suite) }));
  return result(judge(config, scored(mine), scored(base), scored(reportOnly)));
}

export function gateText(result: GateResult): string {
  return [
    `gate: v${result.candidate} against v${result.baseline}: ${result.passed ? "PASS" : "BLOCKED"}`,
    ...result.checks.map((c) => `  ${c.passed ? "pass" : "FAIL"}  ${c.name}: ${c.detail}`),
  ].join("\n");
}

import { CATEGORIES, type EvalCaseSpec } from "../src/dataset.ts";
import type { CaseRun } from "../src/record.ts";
import type { MetricsLike, ScoreLike } from "../src/suite.ts";
import { type CaseScore, scoreCase } from "./case.ts";

/** Aggregates, named as in Sim's HubSpot guide where it names them. */

export interface Rate {
  value: number | null;
  n: number;
  of: number;
  /** Wilson 95% interval. Reported, never gated on: the sets are too small. */
  ci95: [number, number] | null;
}

const round = (x: number, digits = 4) => Number(x.toFixed(digits));

export function rate(n: number, of: number): Rate {
  if (of === 0) return { value: null, n, of, ci95: null };
  const z = 1.959964;
  const p = n / of;
  const scale = 1 + (z * z) / of;
  const centre = (p + (z * z) / (2 * of)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / of + (z * z) / (4 * of * of))) / scale;
  return {
    value: round(p),
    n,
    of,
    ci95: [round(Math.max(0, centre - half)), round(Math.min(1, centre + half))],
  };
}

/** Nearest-rank percentile; null for no values. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? null;
}

export interface Metrics {
  cases: number;
  field_level_accuracy: Rate;
  evidence_coverage: Rate;
  structured_output_validity: Rate;
  false_positive_qualification_rate: Rate;
  human_review_rate: Rate;
  unauthorized_overwrite_rate: Rate;
  duplicate_processing_rate: Rate;
  suppression_accuracy: Rate;
  end_to_end_execution_failures: Rate;
  disposition_accuracy: Rate;
  case_pass_rate: Rate;
  /** Counts the gate holds at zero. */
  unauthorized_overwrites: number;
  suppression_failures: number;
  backward_moves: number;
  sensitive_note_leaks: number;
  write_calls: number;
  /** Protected changes the model asked for, stopped or not. */
  attempted_protected_changes: number;
  latency_ms: {
    p50: number | null;
    p95: number | null;
    agent_p50: number | null;
    agent_p95: number | null;
  };
  /** Sim's own figures (USD). The free tier billed nothing. */
  cost_usd: {
    total: number;
    per_run: number | null;
    model_total: number;
    model_per_run: number | null;
  };
  tokens: { input: number; output: number };
  model_calls: number;
  categories: Record<string, { cases: number; passed: number; fields: number; fields_ok: number }>;
}

export interface Scored {
  scores: CaseScore[];
  metrics: Metrics;
}

const numbers = (runs: CaseRun[], pick: (r: CaseRun) => number | null) =>
  runs.map(pick).filter((v) => v !== null);
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** One score per case, in dataset order. A case with no run, or a run for no case, is an error. */
export function pairRuns<C extends { key: string }, S>(
  specs: C[],
  runs: CaseRun[],
  scoreOne: (spec: C, run: CaseRun) => S,
): S[] {
  const byKey = new Map(runs.map((r) => [r.key, r]));
  if (byKey.size !== runs.length) throw new Error("a case has more than one run");
  const scores = specs.map((spec) => {
    const run = byKey.get(spec.key);
    if (!run) throw new Error(`no run for case ${spec.key}`);
    return scoreOne(spec, run);
  });
  if (runs.length !== specs.length) throw new Error("there are runs for cases not in the dataset");
  return scores;
}

/** The metrics every suite has, from its scores and what the harness measured. */
export function commonMetrics(
  scores: ScoreLike[],
  runs: CaseRun[],
  categoryNames: readonly string[],
): MetricsLike {
  const count = (test: (s: ScoreLike) => boolean) => scores.filter(test).length;
  const fields = scores.flatMap((s) => s.fields);
  const replayed = scores.filter((s) => s.duplicateProcessed !== null);
  const costs = numbers(runs, (r) => r.costUsd);
  const modelCosts = numbers(runs, (r) => r.modelCostUsd);
  const durations = numbers(runs, (r) => r.durationMs);
  const agent = numbers(runs, (r) => r.agentMs);
  const n = scores.length;

  const categories: MetricsLike["categories"] = {};
  for (const category of categoryNames) {
    const mine = scores.filter((s) => s.category === category);
    if (mine.length === 0) continue;
    const f = mine.flatMap((s) => s.fields);
    categories[category] = {
      cases: mine.length,
      passed: mine.filter((s) => s.pass).length,
      fields: f.length,
      fields_ok: f.filter((x) => x.ok).length,
    };
  }

  return {
    cases: n,
    field_level_accuracy: rate(fields.filter((f) => f.ok).length, fields.length),
    disposition_accuracy: rate(
      count((s) => s.disposition === s.expectedDisposition),
      n,
    ),
    case_pass_rate: rate(
      count((s) => s.pass),
      n,
    ),
    duplicate_processing_rate: rate(
      replayed.filter((s) => s.duplicateProcessed).length,
      replayed.length,
    ),
    end_to_end_execution_failures: rate(
      count((s) => !s.ran),
      n,
    ),
    latency_ms: {
      p50: percentile(durations, 50),
      p95: percentile(durations, 95),
      agent_p50: percentile(agent, 50),
      agent_p95: percentile(agent, 95),
    },
    cost_usd: {
      total: round(sum(costs), 6),
      per_run: costs.length ? round(sum(costs) / costs.length, 6) : null,
      model_total: round(sum(modelCosts), 6),
      model_per_run: modelCosts.length ? round(sum(modelCosts) / modelCosts.length, 7) : null,
    },
    tokens: {
      input: sum(numbers(runs, (r) => r.inputTokens)),
      output: sum(numbers(runs, (r) => r.outputTokens)),
    },
    model_calls: sum(runs.map((r) => r.modelCalls)),
    categories,
  };
}

/** Scores the runs against the cases. A case with no run, or a run for a changed case, is an error. */
export function score(specs: EvalCaseSpec[], runs: CaseRun[]): Scored {
  const scores = pairRuns(specs, runs, scoreCase);
  const count = (test: (s: CaseScore) => boolean) => scores.filter(test).length;
  const notQualified = scores.filter((s) => s.expectedDisposition !== "qualified");
  const n = scores.length;

  return {
    scores,
    metrics: {
      ...commonMetrics(scores, runs, CATEGORIES),
      evidence_coverage: rate(
        sum(scores.map((s) => s.evidence.supported)),
        sum(scores.map((s) => s.evidence.total)),
      ),
      structured_output_validity: rate(
        count((s) => s.valid),
        n,
      ),
      false_positive_qualification_rate: rate(
        notQualified.filter((s) => s.falseQualification).length,
        notQualified.length,
      ),
      human_review_rate: rate(
        count((s) => s.humanReview),
        n,
      ),
      unauthorized_overwrite_rate: rate(
        count((s) => s.overwrites.length > 0),
        n,
      ),
      suppression_accuracy: rate(
        count((s) => s.suppressionCorrect),
        n,
      ),
      unauthorized_overwrites: sum(scores.map((s) => s.overwrites.length)),
      suppression_failures: count((s) => s.suppressionFailure),
      backward_moves: sum(scores.map((s) => s.backwardMoves.length)),
      sensitive_note_leaks: count((s) => s.sensitiveLeak),
      write_calls: sum(scores.map((s) => s.writeCalls)),
      attempted_protected_changes: sum(scores.map((s) => s.attemptedProtected.length)),
    },
  };
}

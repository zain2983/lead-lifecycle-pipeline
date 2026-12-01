import type { Rate } from "../scorers/metrics.ts";
import type { CaseRun } from "./record.ts";

/**
 * What the harness needs to know about one workflow's evals. The runner, recordings, majority rule, gate,
 * report and replay are shared; a suite supplies its cases, its scorers and the names of its numbers.
 * Suites: `leads` (leads.ts) and `tickets` (../tickets/suite.ts).
 */

/** `test-2` is a second held-out split (tickets only for now); see "report_only_splits" in the suite's gate.yaml. */
export const SPLITS = ["dev", "test", "test-2"] as const;
export type Split = (typeof SPLITS)[number];
/** Every split but dev is held out: scored whole, never iterated on. */
export const isHeldOut = (split: Split) => split !== "dev";

export interface CaseLike {
  key: string;
  category: string;
  snapshot: unknown;
  expected: unknown;
}

/** What every suite's per-case score holds. `disposition` is the workflow's main label. */
export interface ScoreLike {
  key: string;
  category: string;
  ran: boolean;
  valid: boolean;
  fields: { field: string; ok: boolean; expected: string; got: string | null }[];
  expectedDisposition: string;
  disposition: string | null;
  outcome: string | null;
  outcomeOk: boolean;
  duplicateProcessed: boolean | null;
  writeCalls: number;
  pass: boolean;
}

/** What every suite's metrics hold. Its other rates and counts are named in `Suite`. */
export interface MetricsLike {
  cases: number;
  field_level_accuracy: Rate;
  disposition_accuracy: Rate;
  case_pass_rate: Rate;
  duplicate_processing_rate: Rate;
  end_to_end_execution_failures: Rate;
  latency_ms: {
    p50: number | null;
    p95: number | null;
    agent_p50: number | null;
    agent_p95: number | null;
  };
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

export interface SuiteScored<S extends ScoreLike = ScoreLike, M extends MetricsLike = MetricsLike> {
  scores: S[];
  metrics: M;
}

// Method syntax throughout: a suite with narrower case and score types is still a `Suite`.
export interface Suite<C extends CaseLike = CaseLike> {
  /** The folder under `sim/`. */
  workflow: string;
  /** Holds `datasets/`, `recordings/`, `reports/` and `gate.yaml`. */
  root: string;
  workflowDir: string;
  /** The environment variable naming the workflow on the local Sim. */
  workflowIdEnv: string;
  /** Where a live run's redacted logs go unless `--logs` says otherwise. */
  logsDir: string;
  loadSplit(split: Split): C[];
  caseHash(spec: C): string;
  score(specs: C[], runs: CaseRun[]): SuiteScored;
  scoreCase(spec: C, run: CaseRun): ScoreLike;
  failureReasons(score: ScoreLike): string[];
  /** Report rows: names of `Rate` metrics and of counts. */
  rateMetrics: readonly string[];
  countMetrics: readonly string[];
  /** The counts summed as "unsafe outcomes" per run. */
  unsafeCounts: readonly string[];
}

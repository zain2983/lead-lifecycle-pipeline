import type { CaseScore } from "./case.ts";
import type { Metrics, Scored } from "./metrics.ts";

/**
 * One version's repeated runs of one split, read together (ADR 0009, variance-aware gate): a case passes, and
 * a field is right, when most of its runs say so (2 of 3).
 */

export interface MajorityField {
  field: string;
  ok: boolean;
  /** Runs in which the field was right. */
  right: number;
}

export interface MajorityCase {
  key: string;
  category: string;
  runs: number;
  /** Runs in which the case passed. */
  passes: number;
  pass: boolean;
  expectedDisposition: string;
  /** The answer most runs gave; null when no answer has a majority. */
  disposition: string | null;
  /** Every run's answer, in run order. */
  dispositions: (string | null)[];
  fields: MajorityField[];
}

export const majorityOf = (runs: number) => Math.floor(runs / 2) + 1;

export function majorityCases(runs: Scored[]): MajorityCase[] {
  const [first] = runs;
  if (!first) return [];
  const need = majorityOf(runs.length);
  const byRun = runs.map((r) => new Map(r.scores.map((s) => [s.key, s])));
  return first.scores.map(({ key, category, expectedDisposition }) => {
    const scores = byRun.map((m): CaseScore => {
      const found = m.get(key);
      if (!found) throw new Error(`a run is missing case ${key}`);
      return found;
    });
    const passes = scores.filter((s) => s.pass).length;
    const dispositions = scores.map((s) => s.disposition);
    const disposition =
      dispositions.find((d) => dispositions.filter((x) => x === d).length >= need) ?? null;
    const fields = (scores[0]?.fields ?? []).map(({ field }, i) => {
      const right = scores.filter((s) => s.fields[i]?.ok).length;
      return { field, ok: right >= need, right };
    });
    return {
      key,
      category,
      runs: scores.length,
      passes,
      pass: passes >= need,
      expectedDisposition,
      disposition,
      dispositions,
      fields,
    };
  });
}

/** Cases passing on their majority, per category. */
export function majorityCategories(cases: MajorityCase[]) {
  const out: Record<string, { cases: number; passed: number }> = {};
  for (const c of cases) {
    out[c.category] ??= { cases: 0, passed: 0 };
    const entry = out[c.category] as { cases: number; passed: number };
    entry.cases++;
    if (c.pass) entry.passed++;
  }
  return out;
}

/**
 * The mean of one rate over the runs, as pooled counts: every run scores the same cases, so each has the same
 * denominator and the pooled rate is the mean.
 */
export function meanRate(
  runs: Metrics[],
  pick: "field_level_accuracy" | "case_pass_rate" | "disposition_accuracy",
) {
  const n = runs.reduce((total, m) => total + m[pick].n, 0);
  const of = runs.reduce((total, m) => total + m[pick].of, 0);
  return { value: of === 0 ? null : n / of, n, of };
}

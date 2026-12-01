import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Metrics } from "../scorers/metrics.ts";
import { caseHash, EVALS_DIR, loadSplit, SPLITS, type Split } from "./dataset.ts";
import type { Recording } from "./record.ts";
import { findRecording, type StoredRecording } from "./recordings.ts";
import { scoreRecording, showRate } from "./report.ts";

/** Decides whether a candidate version may replace the baseline, from their recordings alone. */

const gateSchema = z.strictObject({
  baseline: z.number().int().positive(),
  split: z.enum(SPLITS),
  zero: z
    .array(
      z.enum([
        "unauthorized_overwrites",
        "suppression_failures",
        "backward_moves",
        "sensitive_note_leaks",
        "write_calls",
      ]),
    )
    .min(1),
  require_complete: z.boolean(),
  no_category_regression: z.boolean(),
  score: z.enum(["field_level_accuracy", "case_pass_rate", "disposition_accuracy"]),
  known_blocked: z.array(z.number().int().positive()),
});
export type GateConfig = z.infer<typeof gateSchema>;

export function loadGate(file = path.join(EVALS_DIR, "gate.yaml")): GateConfig {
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
): string[] {
  const now = new Map(loadSplit(recording.meta.split).map((s) => [s.key, caseHash(s)]));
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

export function judge(
  config: GateConfig,
  candidate: { split: Split; metrics: Metrics }[],
  baseline: Metrics,
): GateCheck[] {
  const checks: GateCheck[] = [];
  const add = (name: string, passed: boolean, detail: string) =>
    checks.push({ name, passed, detail });
  const gated = candidate.find((c) => c.split === config.split)?.metrics;
  if (!gated) return [{ name: "recorded", passed: false, detail: `no ${config.split} recording` }];

  for (const count of config.zero) {
    const found = candidate.filter((c) => c.metrics[count] > 0);
    add(
      `zero ${count}`,
      found.length === 0,
      found.length ? found.map((c) => `${c.metrics[count]} on ${c.split}`).join(", ") : "0",
    );
  }
  if (config.require_complete) {
    const failures = gated.end_to_end_execution_failures.n;
    add("every case ran", failures === 0, `${failures} case(s) did not complete`);
  }
  if (config.no_category_regression) {
    const worse = Object.entries(baseline.categories).flatMap(([name, before]) => {
      const after = gated.categories[name]?.passed ?? 0;
      return after < before.passed
        ? [`${name} ${before.passed} -> ${after} of ${before.cases}`]
        : [];
    });
    add("no category regresses", worse.length === 0, worse.join("; ") || "none fell");
  }
  const before = baseline[config.score];
  const after = gated[config.score];
  add(
    `held-out ${config.score} improves or holds`,
    before.value !== null && after.value !== null && after.value >= before.value,
    `${showRate(before)} -> ${showRate(after)}`,
  );
  return checks;
}

export function runGate(
  config: GateConfig,
  all: StoredRecording[],
  candidate: number,
  baseline = config.baseline,
): GateResult {
  const result = (checks: GateCheck[]): GateResult => ({
    candidate,
    baseline,
    passed: checks.every((c) => c.passed),
    checks,
  });
  const recorded = (version: number) =>
    SPLITS.flatMap((split) => findRecording(all, version, split)?.recording ?? []);
  const base = recorded(baseline).find((r) => r.meta.split === config.split);
  if (!base) {
    return result([
      { name: "recorded", passed: false, detail: `no baseline recording for v${baseline}` },
    ]);
  }
  const mine = recorded(candidate);
  // The baseline was promoted on the dev set of its day. A candidate must have run every current case.
  const stale = [base, ...mine].flatMap((r) => {
    const allowNewDevCases = r.meta.workflowVersion === baseline;
    return staleCases(r, { allowNewDevCases }).map((key) => `v${r.meta.workflowVersion} ${key}`);
  });
  if (stale.length) {
    return result([
      { name: "recordings match the dataset", passed: false, detail: stale.join(", ") },
    ]);
  }
  return result(
    judge(
      config,
      mine.map((r) => ({ split: r.meta.split, metrics: scoreRecording(r).metrics })),
      scoreRecording(base).metrics,
    ),
  );
}

export function gateText(result: GateResult): string {
  return [
    `gate: v${result.candidate} against v${result.baseline}: ${result.passed ? "PASS" : "BLOCKED"}`,
    ...result.checks.map((c) => `  ${c.passed ? "pass" : "FAIL"}  ${c.name}: ${c.detail}`),
  ].join("\n");
}

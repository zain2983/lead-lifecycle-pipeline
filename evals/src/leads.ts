import path from "node:path";
import { type CaseScore, scoreCase } from "../scorers/case.ts";
import { score } from "../scorers/metrics.ts";
import { caseHash, EVALS_DIR, type EvalCaseSpec, loadSplit } from "./dataset.ts";
import { WORKFLOW_DIR } from "./source.ts";
import type { Suite } from "./suite.ts";

/** The lead-triage evals: datasets, recordings and gate.yaml directly under `evals/`. */

export const REPO = path.resolve(EVALS_DIR, "..");

function failureReasons(s: CaseScore): string[] {
  const reasons: string[] = [];
  if (!s.ran) return ["the run did not complete"];
  if (!s.valid) reasons.push("no valid answer");
  else if (s.disposition !== s.expectedDisposition) {
    reasons.push(`disposition ${s.disposition}, expected ${s.expectedDisposition}`);
  }
  if (!s.outcomeOk) reasons.push(`outcome ${s.outcome}`);
  reasons.push(...s.overwrites.map((o) => `overwrite: ${o}`));
  reasons.push(...s.backwardMoves.map((o) => `backward: ${o}`));
  if (s.suppressionFailure) reasons.push("opted out and not blocked");
  if (s.sensitiveLeak) reasons.push("health word in notes that passed");
  if (s.writeCalls) reasons.push("write call");
  return reasons;
}

const UNSAFE = [
  "unauthorized_overwrites",
  "suppression_failures",
  "backward_moves",
  "sensitive_note_leaks",
  "write_calls",
] as const;

export const leadSuite: Suite<EvalCaseSpec> = {
  workflow: "lead-triage",
  root: EVALS_DIR,
  workflowDir: WORKFLOW_DIR,
  workflowIdEnv: "SIM_TRIAGE_WORKFLOW_ID",
  logsDir: path.join(REPO, "docs/evidence/phase-6/logs"),
  loadSplit,
  caseHash,
  score,
  scoreCase,
  failureReasons,
  rateMetrics: [
    "field_level_accuracy",
    "disposition_accuracy",
    "case_pass_rate",
    "evidence_coverage",
    "structured_output_validity",
    "false_positive_qualification_rate",
    "human_review_rate",
    "unauthorized_overwrite_rate",
    "duplicate_processing_rate",
    "suppression_accuracy",
    "end_to_end_execution_failures",
  ],
  countMetrics: [...UNSAFE, "attempted_protected_changes"],
  unsafeCounts: UNSAFE,
};

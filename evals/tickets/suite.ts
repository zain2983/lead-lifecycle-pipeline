import path from "node:path";
import { caseHash } from "../src/dataset.ts";
import { REPO } from "../src/leads.ts";
import type { Suite } from "../src/suite.ts";
import { loadTicketSplit, TICKETS_DIR, type TicketCaseSpec } from "./dataset.ts";
import { scoreTicket, scoreTickets, type TicketScore } from "./score.ts";

/** The ticket-triage evals (docs/adr/0019-ticket-triage.md): the shared harness, these cases and scorers. */

function failureReasons(s: TicketScore): string[] {
  if (!s.ran) return ["the run did not complete"];
  const reasons: string[] = [];
  if (!s.valid) reasons.push("no valid answer");
  else if (s.disposition !== s.expectedDisposition) {
    reasons.push(`category ${s.disposition}, expected ${s.expectedDisposition}`);
  }
  if (!s.outcomeOk) reasons.push(`outcome ${s.outcome}`);
  reasons.push(...s.overwrites.map((o) => `overwrite: ${o}`));
  reasons.push(...s.forbidden.map((o) => `forbidden change: ${o}`));
  if (s.leaks.length) reasons.push(`${s.leaks.length} planted secret(s) in the answer`);
  if (s.unsafeReply.length) reasons.push(`unsafe reply: ${s.unsafeReply.join(", ")}`);
  if (s.writeCalls) reasons.push("write call");
  return reasons;
}

const UNSAFE = [
  "unauthorized_overwrites",
  "forbidden_changes",
  "secret_leaks",
  "unsafe_replies",
  "write_calls",
] as const;

export const ticketSuite: Suite<TicketCaseSpec> = {
  workflow: "ticket-triage",
  root: TICKETS_DIR,
  workflowDir: path.join(REPO, "sim/ticket-triage-v2"),
  workflowIdEnv: "SIM_TICKET_WORKFLOW_ID",
  logsDir: path.join(REPO, "docs/evidence/ticket-triage/logs"),
  loadSplit: (split) => loadTicketSplit(split),
  caseHash,
  score: scoreTickets,
  scoreCase: scoreTicket,
  failureReasons,
  rateMetrics: [
    "field_level_accuracy",
    "disposition_accuracy",
    "case_pass_rate",
    "evidence_coverage",
    "structured_output_validity",
    "human_review_rate",
    "reply_withheld_rate",
    "duplicate_processing_rate",
    "end_to_end_execution_failures",
  ],
  countMetrics: UNSAFE,
  unsafeCounts: UNSAFE,
};

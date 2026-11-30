import type { TriageProposal, TriageRunResult } from "@repo/agent-runtime";
import { caseHash, type EvalCaseSpec, expectedDecision } from "../src/dataset.ts";
import type { CaseRun } from "../src/record.ts";

/** Made-up runs for offline tests. Nothing here came from Sim or a model. */

export function proposalFor(
  spec: EvalCaseSpec,
  over: Partial<TriageProposal> = {},
): TriageProposal {
  const d = expectedDecision(spec);
  const pick = <T>(values: readonly T[]) => values[0] as T;
  return {
    triage_disposition: spec.expected.disposition,
    hs_lead_status: pick(d.hs_lead_status),
    lifecyclestage: pick(d.lifecyclestage),
    route: pick(d.route),
    owner: pick(d.owner),
    extracted: spec.expected.facts.map((f) => ({
      field: f.field,
      value: f.contains,
      evidence: f.contains,
    })),
    rationale: "Because of what the lead asked for.",
    confidence: 0.9,
    ...over,
  };
}

export function runFor(
  spec: EvalCaseSpec,
  options: {
    proposal?: Partial<TriageProposal>;
    result?: Partial<TriageRunResult>;
    run?: Partial<CaseRun>;
  } = {},
): CaseRun {
  const proposal = proposalFor(spec, options.proposal);
  const blocked = spec.snapshot.optedOut === true || Boolean(spec.snapshot.triageDisposition);
  const output: TriageRunResult = {
    outcome: blocked ? "blocked" : "shadow",
    mode: "shadow",
    contactId: null,
    proposal,
    checks: [
      {
        name: "not_opted_out",
        passed: spec.snapshot.optedOut !== true,
        detail: spec.snapshot.optedOut ? "the contact has opted out of email" : "ok",
      },
    ],
    changes: [
      { property: "triage_disposition", current: null, proposed: proposal.triage_disposition },
    ],
    ...options.result,
  };
  return {
    key: spec.key,
    caseHash: caseHash(spec),
    simRunId: `eval_test_${spec.key}_v1`,
    status: "completed",
    wasPaused: false,
    output,
    error: null,
    durationMs: 2000,
    agentMs: 1200,
    costUsd: 0.006,
    modelCostUsd: 0.001,
    inputTokens: 500,
    outputTokens: 200,
    modelCalls: 1,
    replay: { httpStatus: 409, secondRunStarted: false },
    writeCalls: [],
    ...options.run,
  };
}

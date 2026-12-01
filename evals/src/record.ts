import { z } from "zod";
import { SPLITS } from "./dataset.ts";

/**
 * What one eval run keeps per case: exactly what Sim answered, plus what the harness measured. Scores are
 * never stored here; they are computed from this, so CI can compute them again.
 */

export const caseRunSchema = z.strictObject({
  key: z.string(),
  /** Hash of the case as it was sent and labelled (dataset.ts `caseHash`). */
  caseHash: z.string(),
  simRunId: z.string(),
  /** `unknown`: the harness stopped waiting, or never got an answer. Not `failed`, not `completed`. */
  status: z.enum(["completed", "failed", "cancelled", "unknown"]),
  /** True when the run was found paused and the harness cancelled it. */
  wasPaused: z.boolean(),
  /** The Response block's body exactly as returned; null when the run has none. */
  output: z.unknown(),
  /** Sim's error exactly as returned. */
  error: z.unknown(),
  durationMs: z.number().nullable(),
  agentMs: z.number().nullable(),
  costUsd: z.number().nullable(),
  modelCostUsd: z.number().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  /** Model requests seen in the trace. A retry that left no segment isn't counted. */
  modelCalls: z.number().int().nonnegative(),
  /** The same X-Run-Id sent again after the run ended. Null: not checked. */
  replay: z.strictObject({ httpStatus: z.number(), secondRunStarted: z.boolean() }).nullable(),
  /** Names of trace spans that call out of Sim to change something. Must be empty in an eval. */
  writeCalls: z.array(z.string()),
});
export type CaseRun = z.infer<typeof caseRunSchema>;

export const recordingSchema = z.strictObject({
  meta: z.strictObject({
    evalRunId: z.string(),
    workflowId: z.string(),
    workflowVersion: z.number().int().positive(),
    split: z.enum(SPLITS),
    model: z.string(),
    /** Hash of the sim/lead-triage source that the deployed version was checked against. */
    sourceHash: z.string(),
    startedAt: z.string(),
    completedAt: z.string(),
    /**
     * Set when this is one of the repeated runs of a held-out series: `of` runs of each of two versions, made
     * together and interleaved (ADR 0009, variance-aware gate).
     */
    series: z
      .strictObject({
        id: z.string(),
        run: z.number().int().positive(),
        of: z.number().int().positive(),
      })
      .optional(),
  }),
  cases: z.array(caseRunSchema),
  /** The metrics computed when the run was recorded. Replay computes them again and compares. */
  summary: z.unknown(),
});
export type Recording = z.infer<typeof recordingSchema>;

/**
 * Cases whose run finished but whose evidence is missing: no trace was read (so "no write call" and "model
 * calls" are unknown, not zero) or the replay of the run ID was never checked (so "no double run" is unknown).
 * Absence of evidence is not a pass: the gate blocks on these.
 */
export function unobservedCases(cases: CaseRun[]): string[] {
  return cases.flatMap((c) => {
    if (c.status !== "completed") return [];
    const missing = [
      ...(c.modelCalls === 0 ? ["no trace"] : []),
      ...(c.replay === null ? ["replay not checked"] : []),
    ];
    return missing.length ? [`${c.key} (${missing.join(", ")})`] : [];
  });
}

/**
 * Cases whose Sim run ID isn't the one this recording's eval run and version would have given them
 * (`evalRunIdFor` in runner.ts). A recording relabelled as another version, or with cases lifted from another
 * run, names the wrong IDs. This is a consistency check, not a signature: whoever rewrites the IDs too can pass it.
 */
export function foreignCases(recording: Recording): string[] {
  const { evalRunId, workflowVersion } = recording.meta;
  return recording.cases
    .filter((c) => c.simRunId !== `eval_${evalRunId}_${c.key}_v${workflowVersion}`)
    .map((c) => c.key);
}

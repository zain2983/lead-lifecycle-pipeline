import { score } from "../scorers/metrics.ts";
import { loadSplit, type Split } from "../src/dataset.ts";
import type { CaseRun, Recording } from "../src/record.ts";
import type { StoredRecording } from "../src/recordings.ts";
import { runFor } from "./helpers.ts";

/** A made-up recording: the `wrong` cases answer nurture. Nothing here came from Sim or a model. */
export function recording(
  version: number,
  options: {
    wrong?: string[];
    change?: (run: CaseRun) => CaseRun;
    split?: Split;
    hash?: string;
  } = {},
): StoredRecording {
  const { wrong = [], change = (r) => r, split = "test", hash = "0".repeat(64) } = options;
  const specs = loadSplit(split);
  const cases = specs.map((spec) =>
    change(
      runFor(spec, wrong.includes(spec.key) ? { proposal: { triage_disposition: "nurture" } } : {}),
    ),
  );
  const value: Recording = {
    meta: {
      evalRunId: `r${version}`,
      workflowId: "wf",
      workflowVersion: version,
      split,
      model: "test",
      sourceHash: hash,
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:01:00Z",
    },
    cases,
    summary: score(specs, cases).metrics,
  };
  return { file: `v${version}`, recording: value };
}

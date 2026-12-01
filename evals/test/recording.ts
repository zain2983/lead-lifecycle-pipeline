import { score } from "../scorers/metrics.ts";
import { loadSplit, type Split } from "../src/dataset.ts";
import type { CaseRun, Recording } from "../src/record.ts";
import type { StoredRecording } from "../src/recordings.ts";
import { evalRunIdFor } from "../src/runner.ts";
import { runFor } from "./helpers.ts";

/** Give each case the Sim run ID its recording's eval run and version would have (runner.ts `evalRunIdFor`). */
export function relabel(value: Recording): Recording {
  const { evalRunId, workflowVersion } = value.meta;
  value.cases = value.cases.map((c) => ({
    ...c,
    simRunId: evalRunIdFor(evalRunId, c.key, workflowVersion),
  }));
  return value;
}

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
  const evalRunId = `r${version}`;
  const value: Recording = {
    meta: {
      evalRunId,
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
  return { file: `v${version}`, recording: relabel(value) };
}

/**
 * A made-up held-out series of one version: one recording per run. `wrong[i]` answers nurture in run i + 1, and
 * `change` sees the run number.
 */
export function series(
  version: number,
  options: {
    wrong?: string[][];
    change?: (run: CaseRun, runNumber: number) => CaseRun;
    id?: string;
    of?: number;
    hash?: string;
    completedAt?: string;
  } = {},
): StoredRecording[] {
  const { wrong = [], change = (r) => r, id = "series-a", of = 3, hash, completedAt } = options;
  return Array.from({ length: of }, (_, i) => i + 1).map((run) => {
    const one = recording(version, {
      wrong: wrong[run - 1] ?? [],
      change: (r) => change(r, run),
      ...(hash && { hash }),
    });
    one.file = `v${version}-${id}-r${run}`;
    one.recording.meta.series = { id, run, of };
    one.recording.meta.evalRunId = `${id}-v${version}-r${run}`;
    relabel(one.recording);
    if (completedAt) one.recording.meta.completedAt = completedAt;
    return one;
  });
}

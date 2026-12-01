import { canonicalJson } from "./dataset.ts";
import { type GateConfig, gateText, runGate, staleCases } from "./gate.ts";
import { leadSuite } from "./leads.ts";
import { foreignCases } from "./record.ts";
import { hashFolder, type StoredRecording } from "./recordings.ts";
import { scoreRecording } from "./report.ts";
import { harnessFailures } from "./runner.ts";
import type { Suite } from "./suite.ts";

/**
 * The CI gate: re-scores every recording with today's scorers and applies `gate.yaml`, with no model, no Sim
 * and no database. It fails when the workflow's source has no recording of its own.
 */

export interface ReplayResult {
  passed: boolean;
  lines: string[];
}

export function replay(
  config: GateConfig,
  all: StoredRecording[],
  currentHash: string,
  suite: Suite = leadSuite,
  /** The model the checked-out source names: a recording of this source must say the same. */
  currentModel?: string,
): ReplayResult {
  const lines: string[] = [];
  let passed = true;
  const fail = (line: string) => {
    passed = false;
    lines.push(`FAIL  ${line}`);
  };
  const ok = (line: string) => lines.push(`pass  ${line}`);

  for (const { recording } of all) {
    const { meta } = recording;
    const run = meta.series ? ` run ${meta.series.run} of ${meta.series.of}` : "";
    const name = `v${meta.workflowVersion} ${meta.split}${run} (${hashFolder(meta.sourceHash)})`;
    if (
      currentModel !== undefined &&
      meta.sourceHash === currentHash &&
      meta.model !== currentModel
    ) {
      fail(`${name}: recorded model ${meta.model}, but this source names ${currentModel}`);
    }
    const foreign = foreignCases(recording);
    if (foreign.length) {
      fail(
        `${name}: cases not run under this recording's eval run and version: ${foreign.join(", ")}`,
      );
      continue;
    }
    // The gate below demands every current case of the version being judged.
    const stale = staleCases(recording, { allowNewDevCases: true }, suite);
    if (stale.length) {
      fail(`${name}: cases changed since it was recorded: ${stale.join(", ")}`);
      continue;
    }
    const harness = harnessFailures(recording.cases);
    if (harness.length) fail(`${name}: ${harness.join("; ")}`);
    const now = scoreRecording(recording, suite).metrics;
    if (canonicalJson(now) !== canonicalJson(recording.summary)) {
      fail(`${name}: today's scorers give other numbers than the recorded summary`);
    } else {
      ok(`${name}: re-scored, same numbers`);
    }
  }

  // A deployed version never changes, so two sources under one version number means one recording is wrong.
  const hashes = new Map<number, Set<string>>();
  for (const { recording } of all) {
    const { workflowVersion, sourceHash } = recording.meta;
    hashes.set(workflowVersion, (hashes.get(workflowVersion) ?? new Set()).add(sourceHash));
  }
  for (const [version, seen] of hashes) {
    if (seen.size > 1) {
      fail(
        `v${version} is recorded under ${seen.size} sources: ${[...seen].map(hashFolder).join(", ")}`,
      );
    }
  }

  // The source in this checkout must be a version that was run on the held-out split.
  const current = all
    .map((r) => r.recording.meta)
    .filter((m) => m.sourceHash === currentHash && m.split === config.split)
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    .at(-1);
  if (!current) {
    fail(
      `sim/${suite.workflow} (${hashFolder(currentHash)}) has no ${config.split} recording: it changed since the last eval. Deploy it, then pnpm eval run`,
    );
  } else {
    const result = runGate(config, all, current.workflowVersion, config.baseline, suite);
    if (result.passed) ok(gateText(result));
    else fail(gateText(result));
  }

  // Judged on the runs they have: asking for more would block them for lack of runs, whatever they answered.
  for (const version of config.known_blocked) {
    const result = runGate({ ...config, runs: 1 }, all, version, config.baseline, suite);
    const recorded = result.checks.every((c) => c.name !== "recorded");
    if (!recorded) fail(`v${version} should be blocked, but has no recording`);
    else if (result.passed) fail(`v${version} is known to be bad and the gate passes it`);
    else ok(`v${version} stays blocked`);
  }
  return { passed, lines };
}

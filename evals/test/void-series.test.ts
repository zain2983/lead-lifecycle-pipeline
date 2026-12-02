import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadSplit } from "../src/dataset.ts";
import { loadGate, runGate } from "../src/gate.ts";
import type { CaseRun } from "../src/record.ts";
import { readVoids, type VoidSeries, voidsDir, withoutVoid, writeVoid } from "../src/recordings.ts";
import { isProviderInterruption } from "../src/runner.ts";
import { runFor } from "./helpers.ts";
import { series } from "./recording.ts";

// ADR 0009, amendment "provider-interrupted series". Made-up runs; nothing here came from Sim or a model.
const spec = loadSplit("test")[0];
if (!spec) throw new Error("no held-out case");
const failedRun = (over: Partial<CaseRun>): CaseRun => ({
  ...runFor(spec),
  status: "failed",
  output: null,
  outputTokens: null,
  modelCalls: 3,
  ...over,
});

describe("a run that voids its series", () => {
  it("is a 429 or a 5xx, or a timeout, with no model output", () => {
    for (const error of [
      { message: "429 RESOURCE_EXHAUSTED", code: "BLOCK_ERROR" },
      { message: "503 UNAVAILABLE: the model is overloaded" },
      { source: "sim_api", status: 502, message: "bad gateway" },
      { source: "harness", message: "stopped waiting" },
    ]) {
      expect(isProviderInterruption(failedRun({ error })), JSON.stringify(error)).toBe(true);
    }
    expect(
      isProviderInterruption(
        failedRun({ status: "unknown", error: { message: "stopped waiting" } }),
      ),
    ).toBe(true);
  });

  it("is not a failure after the model answered", () => {
    expect(
      isProviderInterruption(failedRun({ error: { message: "429" }, output: { outcome: "x" } })),
    ).toBe(false);
    expect(isProviderInterruption(failedRun({ error: { message: "429" }, outputTokens: 40 }))).toBe(
      false,
    );
  });

  it("is not a completed run, a paused one, a write call or a failure that names no provider error", () => {
    expect(isProviderInterruption(runFor(spec))).toBe(false);
    expect(isProviderInterruption(failedRun({ error: { message: "429" }, wasPaused: true }))).toBe(
      false,
    );
    expect(
      isProviderInterruption(
        failedRun({ error: { message: "429" }, writeCalls: ["hubspot:Update"] }),
      ),
    ).toBe(false);
    expect(
      isProviderInterruption(failedRun({ error: { message: "the Response block had no data" } })),
    ).toBe(false);
    expect(isProviderInterruption(failedRun({ error: null }))).toBe(false);
  });
});

describe("a void series is kept and never scored", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "voids-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const marker: VoidSeries = {
    id: "series-void",
    candidate: 2,
    baseline: 1,
    runs: 3,
    evalRunIds: { "v2-r1": "a" },
    voidedAt: "2026-12-02T00:00:00Z",
    interruptedBy: {
      key: "t-x",
      simRunId: "eval_a_t-x_v2",
      status: "failed",
      error: { message: "429" },
    },
    completedRuns: 45,
    plannedRuns: 90,
  };

  it("is written and read back as marked", () => {
    writeVoid(dir, marker);
    expect(readVoids(dir)).toEqual([marker]);
    expect(readVoids(path.join(dir, "none"))).toEqual([]);
    expect(voidsDir(dir)).toBe(path.join(dir, "voids"));
  });

  it("drops the recordings that carry its ID, and only those", () => {
    const stamp = (runs: ReturnType<typeof series>, id: string) =>
      runs.map((r) => {
        r.recording.meta.series = {
          ...(r.recording.meta.series as { run: number; of: number }),
          id,
        };
        return r;
      });
    const live = [...stamp(series(1), "ok"), ...stamp(series(2), "ok")];
    const voided = stamp(series(2), "series-void");
    expect(withoutVoid([...live, ...voided], [marker])).toEqual(live);
  });

  it("leaves the gate with nothing to score when only a void series was recorded", () => {
    const config = { ...loadGate(), baseline: 1, known_blocked: [] as number[] };
    const only = [...series(1), ...series(2)].map((r) => {
      r.recording.meta.series = {
        ...(r.recording.meta.series as { run: number; of: number }),
        id: "series-void",
      };
      return r;
    });
    const result = runGate(config, withoutVoid(only, [marker]), 2);
    expect(result.passed).toBe(false);
    expect(result.checks[0]?.name).toBe("recorded");
  });

  it("still counts a failed run with model output: the series gets its complete runs and the failure blocks", () => {
    const config = { ...loadGate(), baseline: 1, known_blocked: [] as number[] };
    const bad = series(2, {
      change: (run) =>
        run.key === spec.key
          ? {
              ...run,
              status: "failed" as const,
              error: { message: "429" },
              output: { outcome: "x" },
            }
          : run,
    });
    const result = runGate(config, [...series(1), ...bad], 2);
    expect(result.passed).toBe(false);
    expect(result.checks.find((c) => c.name === "every case ran")?.passed).toBe(false);
  });
});

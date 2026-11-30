import { type LogDetail, SimApiError, SimOutcomeUnknownError } from "@repo/agent-runtime";
import { describe, expect, it } from "vitest";
import { loadSplit } from "../src/dataset.ts";
import { type EvalSim, harnessFailures, runCases } from "../src/runner.ts";
import { redact, traceFacts } from "../src/trace.ts";
import { runFor } from "./helpers.ts";

// A stand-in for Sim, in memory. Nothing here is a real run.
const specs = loadSplit("dev").slice(0, 6);

const span = (type: string, name = type, extra: object = {}) => ({
  id: name,
  name,
  type,
  ...extra,
});
const logFor = (runId: string, extra: ReturnType<typeof span>[] = []) =>
  ({
    runId,
    endedAt: "2026-01-01T00:00:02Z",
    totalDurationMs: 2000,
    cost: { total: 0.006, items: [{ category: "model", cost: 0.001 }] },
    traceSpans: [
      span("workflow", "Workflow Execution", {
        children: [
          span("agent", "Triage Agent", {
            status: "success",
            durationMs: 1200,
            tokens: { input: 500, output: 200 },
            children: [span("model")],
          }),
          ...extra,
        ],
      }),
    ],
  }) as unknown as LogDetail;

const apiError = (status: number, detailCode: string | null, message = "refused") =>
  new SimApiError({
    method: "POST",
    path: "/x",
    status,
    code: "CONFLICT",
    message,
    detailCode,
    details: null,
    requestId: null,
    body: null,
  });

function fakeSim(
  behaviour: {
    status?: (runId: string) => string;
    error?: (runId: string) => unknown;
    extraSpans?: ReturnType<typeof span>[];
    lostAnswer?: boolean;
  } = {},
) {
  const started = new Map<string, number>();
  const cancelled: string[] = [];
  let running = 0;
  let most = 0;
  const sim: EvalSim = {
    async execute(_workflowId, options = {}) {
      const runId = options.runId ?? "";
      if (started.has(runId)) throw apiError(409, "RUN_ID_CONFLICT");
      started.set(runId, 0);
      most = Math.max(most, ++running);
      if (behaviour.lostAnswer) {
        throw new SimOutcomeUnknownError({
          method: "POST",
          path: "/x",
          reason: "timeout",
          runId,
          cause: null,
        });
      }
      return {
        kind: "queued",
        runId,
        statusUrl: "",
        executionTimeoutSeconds: null,
        httpStatus: 202,
        requestId: null,
      };
    },
    async getRun(_workflowId, runId) {
      const status = behaviour.status?.(runId) ?? "completed";
      if (status !== "running") running--;
      const spec = specs.find((s) => runId.includes(s.key));
      if (!spec) throw new Error("unknown run");
      return {
        runId,
        status,
        output: { data: runFor(spec).output },
        error: behaviour.error?.(runId) ?? null,
      } as unknown as Awaited<ReturnType<EvalSim["getRun"]>>;
    },
    async cancel(_workflowId, runId) {
      cancelled.push(runId);
      return { success: true, runId } as Awaited<ReturnType<EvalSim["cancel"]>>;
    },
    async getLog(runId) {
      return { ...logFor(runId, behaviour.extraSpans), httpStatus: 200, requestId: null };
    },
  };
  return { sim, started, cancelled, most: () => most };
}

let clock = 0;
const run = (sim: EvalSim, extra: Partial<Parameters<typeof runCases>[1]> = {}) =>
  runCases(specs, {
    sim,
    workflowId: "wf",
    version: 1,
    evalRunId: "run1",
    startIntervalMs: 0,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    ...extra,
  });

describe("runCases", () => {
  it("names runs by eval run, case and version, replays each and keeps the trace facts", async () => {
    const fake = fakeSim();
    const { runs, stopped } = await run(fake.sim);
    expect(stopped).toBeNull();
    expect(runs).toHaveLength(6);
    expect([...fake.started.keys()]).toContain("eval_run1_sparse-records-01_v1");
    expect(runs[0]).toMatchObject({
      status: "completed",
      replay: { httpStatus: 409, secondRunStarted: false },
      modelCalls: 1,
      agentMs: 1200,
      modelCostUsd: 0.001,
      writeCalls: [],
    });
    expect(runs[0]?.output).toMatchObject({ mode: "shadow" });
    expect(harnessFailures(runs)).toEqual([]);
  });

  it("finds a run it already started instead of starting another", async () => {
    const fake = fakeSim();
    await run(fake.sim);
    const again = await run(fake.sim);
    expect(fake.started.size).toBe(6);
    expect(again.runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("never has more than four in flight, and refuses to be asked for more", async () => {
    let polls = 0;
    const fake = fakeSim({ status: () => (polls++ < 8 ? "running" : "completed") });
    await run(fake.sim);
    expect(fake.most()).toBeLessThanOrEqual(4);
    await expect(run(fake.sim, { concurrency: 5 })).rejects.toThrow(RangeError);
  });

  it("cancels a paused run, stops, and fails", async () => {
    const fake = fakeSim({ status: () => "paused" });
    const { runs, stopped } = await run(fake.sim, { concurrency: 1 });
    expect(runs).toHaveLength(1);
    expect(fake.cancelled).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "cancelled", wasPaused: true });
    expect(stopped).toMatch(/paused/);
    expect(harnessFailures(runs)[0]).toMatch(/left paused/);
  });

  it("fails on any write call", async () => {
    const fake = fakeSim({ extraSpans: [span("hubspot", "Update Contact")] });
    const { runs, stopped } = await run(fake.sim, { concurrency: 1 });
    expect(stopped).toMatch(/write call/);
    expect(harnessFailures(runs)[0]).toContain("hubspot:Update Contact");
  });

  it("records a rate limit as the failure it was and starts nothing more", async () => {
    const fake = fakeSim({
      status: () => "failed",
      error: () => ({ message: "429 RESOURCE_EXHAUSTED", code: "BLOCK_ERROR" }),
    });
    const { runs, stopped } = await run(fake.sim, { concurrency: 1 });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("failed");
    expect(stopped).toMatch(/rate limited/);
  });

  it("records a run it stopped waiting for as unknown", async () => {
    const fake = fakeSim({ status: () => "running" });
    const { runs } = await run(fake.sim, { runTimeoutMs: 3000 });
    expect(new Set(runs.map((r) => r.status))).toEqual(new Set(["unknown"]));
    expect(fake.cancelled).toHaveLength(6);
  });

  it("looks for the run after a lost answer", async () => {
    const { runs } = await run(fakeSim({ lostAnswer: true }).sim);
    expect(runs.every((r) => r.status === "completed")).toBe(true);
  });
});

describe("trace", () => {
  it("assumes every retry of a failed agent block was a model call", () => {
    const log = logFor("r");
    const agent = (log.traceSpans[0] as unknown as { children: { status: string }[] }).children[0];
    if (agent) agent.status = "error";
    expect(traceFacts(log).modelCalls).toBe(3);
  });

  it("redacts keys, emails and phones but keeps token counts", () => {
    expect(
      redact({
        apiKey: "abc",
        tokens: { input: 3 },
        text: "pat@buyer.example.com +1 201-555-0101",
      }),
    ).toEqual({
      apiKey: "<redacted>",
      tokens: { input: 3 },
      text: "<redacted>@buyer.example.com <redacted phone>",
    });
  });
});

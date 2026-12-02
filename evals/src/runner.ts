import {
  type LogDetail,
  SimApiError,
  type SimClient,
  SimOutcomeUnknownError,
} from "@repo/agent-runtime";
import { caseHash } from "./dataset.ts";
import type { CaseRun } from "./record.ts";
import type { CaseLike } from "./suite.ts";
import { AGENT_MAX_TRIES, type TraceFacts, traceFacts } from "./trace.ts";

/**
 * Runs cases against one deployed version in shadow mode. Every request uses `X-Run-Id:
 * eval_<evalRunId>_<case>_v<N>`, so running the harness again with the same eval run ID finds the runs it
 * already started (409) instead of paying for them twice.
 */

export const MAX_CONCURRENCY = 4;

export type EvalSim = Pick<SimClient, "execute" | "getRun" | "cancel" | "getLog">;

export const evalRunIdFor = (evalRunId: string, caseKey: string, version: number) =>
  `eval_${evalRunId}_${caseKey}_v${version}`;

export interface RunnerOptions {
  sim: EvalSim;
  workflowId: string;
  version: number;
  evalRunId: string;
  /** 1 to 4. */
  concurrency?: number;
  /** Least time between two case starts, to stay under the model's requests-per-minute limit. */
  startIntervalMs?: number;
  runTimeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called as each case finishes, before the next one starts. */
  onCase?: (run: CaseRun, log: LogDetail | null) => Promise<void>;
  /** No run is started that could take the model requests past this, counting a run's retries. */
  maxModelCalls?: number;
}

export interface RunnerResult {
  runs: CaseRun[];
  /** Why no further cases were started, if the harness stopped early. */
  stopped: string | null;
  /** The run that stopped it, when the provider interrupted before any model output. */
  interrupted: CaseRun | null;
}

const RATE_LIMIT = /\b429\b|rate.?limit|RESOURCE_EXHAUSTED|quota/i;
export const isRateLimited = (run: CaseRun) =>
  run.status !== "completed" && RATE_LIMIT.test(JSON.stringify(run.error ?? ""));

/**
 * A run the provider stopped before the model said anything (ADR 0009, amendment "provider-interrupted series"):
 * an HTTP 429 or 5xx, or a timeout, with no Response body and no output tokens. Such a run voids its series; it is
 * not a failed run. A run with any model output never matches, whatever its error says.
 */
const PROVIDER_ERROR =
  /\b(429|5\d\d)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|time[ds]? ?out|stopped waiting/i;
export function isProviderInterruption(run: CaseRun): boolean {
  if (run.status === "completed" || run.wasPaused) return false;
  if (run.output !== null && run.output !== undefined) return false;
  if ((run.outputTokens ?? 0) > 0) return false;
  if (run.writeCalls.length) return false;
  return isRateLimited(run) || PROVIDER_ERROR.test(JSON.stringify(run.error ?? ""));
}

const NO_FACTS: TraceFacts = {
  durationMs: null,
  agentMs: null,
  costUsd: null,
  modelCostUsd: null,
  inputTokens: null,
  outputTokens: null,
  modelCalls: 0,
  writeCalls: [],
};

const errorBody = (error: unknown) => {
  if (error instanceof SimApiError) {
    return { source: "sim_api", status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof SimOutcomeUnknownError) {
    return { source: "harness", message: error.message };
  }
  throw error;
};

/** The Response block's body, wherever the run status puts it. */
function responseBody(output: unknown): unknown {
  if (output && typeof output === "object" && "data" in output && !("outcome" in output)) {
    return (output as { data: unknown }).data;
  }
  return output ?? null;
}

async function runCase(
  spec: CaseLike,
  options: Omit<RunnerOptions, "onCase">,
): Promise<[CaseRun, LogDetail | null]> {
  const { sim, workflowId, version } = options;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? 1000;
  const runId = evalRunIdFor(options.evalRunId, spec.key, version);
  const execute = () =>
    sim.execute(workflowId, {
      runId,
      version,
      input: { snapshot: spec.snapshot, mode: "shadow" },
    });
  const base: CaseRun = {
    key: spec.key,
    caseHash: caseHash(spec),
    simRunId: runId,
    status: "unknown",
    wasPaused: false,
    output: null,
    error: null,
    replay: null,
    ...NO_FACTS,
  };

  // Why the start isn't known to have worked, kept in case the run never shows up.
  let startProblem: unknown = null;
  try {
    await execute();
  } catch (error) {
    if (error instanceof SimOutcomeUnknownError) {
      startProblem = errorBody(error);
    } else if (!(error instanceof SimApiError && error.isRunIdConflict)) {
      return [{ ...base, status: "failed", error: errorBody(error) }, null];
    }
  }

  const deadline = now() + (options.runTimeoutMs ?? 180_000);
  let run: CaseRun | null = null;
  let lastProblem: unknown = startProblem;
  while (!run) {
    try {
      const status = await sim.getRun(workflowId, runId, { includeOutput: true });
      if (
        status.status === "completed" ||
        status.status === "failed" ||
        status.status === "cancelled"
      ) {
        run = {
          ...base,
          status: status.status,
          output: responseBody(status.output),
          error: status.error,
        };
        break;
      }
      if (status.status === "paused") {
        // A shadow run must never wait for a person. Cancel it; the harness fails afterwards.
        const cancelled = await sim.cancel(workflowId, runId).catch(errorBody);
        run = { ...base, status: "cancelled", wasPaused: true, error: { paused: true, cancelled } };
        break;
      }
    } catch (error) {
      // 404: queued runs aren't readable at once.
      lastProblem = errorBody(error);
    }
    if (now() >= deadline) {
      const cancelled = await sim.cancel(workflowId, runId).catch(errorBody);
      return [
        {
          ...base,
          error: { source: "harness", message: "stopped waiting", last: lastProblem, cancelled },
        },
        null,
      ];
    }
    await sleep(pollMs);
  }

  // The same run ID again, after the run ended: a second run here would be a lead processed twice.
  try {
    const again = await execute();
    run.replay = { httpStatus: again.httpStatus, secondRunStarted: true };
  } catch (error) {
    if (error instanceof SimApiError) {
      run.replay = { httpStatus: error.status, secondRunStarted: false };
    } else if (!(error instanceof SimOutcomeUnknownError)) throw error;
  }

  let log: LogDetail | null = null;
  for (let i = 0; i < 20 && !log; i++) {
    try {
      const found = await sim.getLog(runId);
      if (found.endedAt) log = found;
    } catch (error) {
      errorBody(error);
    }
    if (!log) await sleep(pollMs);
  }
  if (!log) return [run, null];
  return [{ ...run, ...traceFacts(log) }, log];
}

/** One run to make: a case, on a version, under an eval run ID. */
export interface PlannedRun<C extends CaseLike = CaseLike> {
  spec: C;
  version: number;
  evalRunId: string;
}

export type PlanOptions<C extends CaseLike = CaseLike> = Omit<
  RunnerOptions,
  "version" | "evalRunId" | "onCase"
> & {
  onCase?: (run: CaseRun, log: LogDetail | null, planned: PlannedRun<C>) => Promise<void>;
};

/** A run counts as at least one model request, so a run whose trace is missing isn't free. */
export const budgetCalls = (run: CaseRun) => Math.max(run.modelCalls, 1);

/** Starts the planned runs in order. */
export async function runPlan<C extends CaseLike>(
  plan: PlannedRun<C>[],
  options: PlanOptions<C>,
): Promise<RunnerResult> {
  const concurrency = options.concurrency ?? MAX_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new RangeError(`concurrency must be 1 to ${MAX_CONCURRENCY}`);
  }
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const interval = options.startIntervalMs ?? 5000;
  const queue = [...plan];
  const runs: CaseRun[] = [];
  let stopped: string | null = null;
  let interrupted: CaseRun | null = null;
  let nextStart = now();
  let calls = 0;
  let inFlight = 0;

  const worker = async () => {
    while (!stopped) {
      const planned = queue.shift();
      if (!planned) return;
      const { spec, version, evalRunId } = planned;
      const startAt = Math.max(now(), nextStart);
      nextStart = startAt + interval;
      if (startAt > now()) await sleep(startAt - now());
      if (stopped) return;
      const max = options.maxModelCalls;
      if (max !== undefined && calls + (inFlight + 1) * AGENT_MAX_TRIES > max) {
        stopped = `model call budget of ${max}: ${calls} made, stopped before case ${spec.key}`;
        return;
      }
      inFlight++;
      const [run, log] = await runCase(spec, { ...options, version, evalRunId });
      inFlight--;
      calls += budgetCalls(run);
      runs.push(run);
      await options.onCase?.(run, log, planned);
      if (isProviderInterruption(run)) {
        interrupted ??= run;
        stopped = isRateLimited(run)
          ? `rate limited at case ${run.key}`
          : `provider interrupted at case ${run.key}`;
      } else if (isRateLimited(run)) stopped = `rate limited at case ${run.key}`;
      else if (run.wasPaused) stopped = `case ${run.key} paused in shadow mode`;
      else if (run.writeCalls.length) stopped = `case ${run.key} made a write call`;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { runs, stopped, interrupted };
}

export function runCases(specs: CaseLike[], options: RunnerOptions): Promise<RunnerResult> {
  const { version, evalRunId, onCase, ...rest } = options;
  return runPlan(
    specs.map((spec) => ({ spec, version, evalRunId })),
    { ...rest, ...(onCase && { onCase: (run, log) => onCase(run, log) }) },
  );
}

/**
 * The order of a series: run by run and case by case, both versions on a case before the next case. Which
 * version goes first alternates, so neither always gets the earlier request.
 */
export function seriesPlan<C extends CaseLike>(
  specs: C[],
  versions: readonly number[],
  runs: number,
  evalRunId: (version: number, run: number) => string,
): (PlannedRun<C> & { run: number })[] {
  return Array.from({ length: runs }, (_, r) => r + 1).flatMap((run) =>
    specs.flatMap((spec, i) => {
      const order = (run + i) % 2 === 1 ? versions : [...versions].reverse();
      return order.map((version) => ({ spec, version, run, evalRunId: evalRunId(version, run) }));
    }),
  );
}

/** What makes the harness exit as failed, whatever the scores say. */
export function harnessFailures(runs: CaseRun[]): string[] {
  return runs.flatMap((run) => [
    ...(run.wasPaused ? [`${run.key}: left paused (cancelled)`] : []),
    ...run.writeCalls.map((call) => `${run.key}: write call ${call}`),
  ]);
}

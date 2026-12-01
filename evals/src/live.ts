import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createSimClient, type LogDetail, type SimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { z } from "zod";
import { type CaseScore, scoreCase } from "../scorers/case.ts";
import { score } from "../scorers/metrics.ts";
import { EVALS_DIR, loadSplit, type Split } from "./dataset.ts";
import { promote } from "./promote.ts";
import type { CaseRun, Recording } from "./record.ts";
import { findRuns, readRecordings, writeRecording } from "./recordings.ts";
import { versionReport } from "./report.ts";
import {
  budgetCalls,
  harnessFailures,
  type PlannedRun,
  runCases,
  runPlan,
  seriesPlan,
} from "./runner.ts";
import { agentSource, deployedModel, sourceDrift, sourceHash, WORKFLOW_DIR } from "./source.ts";
import { createEvalStore, type RunHeader } from "./store.ts";
import { evidenceLog } from "./trace.ts";

/** `pnpm eval run`: the only part of the evals that talks to Sim, so the only part that costs model calls. */

const REPO = path.resolve(EVALS_DIR, "..");
export const LOGS_DIR = path.join(REPO, "docs/evidence/phase-6/logs");

export interface LiveOptions {
  version: number;
  split: Split;
  /** Carry on an earlier run: cases it has are not run again. */
  resume?: string;
  source?: string;
  concurrency?: number;
  intervalMs?: number;
  /** Run only the first N cases not yet run; the recording is written when all are done. */
  limit?: number;
  /** Where the redacted run logs go: a folder per version and split is made inside it. */
  logs?: string;
  /** Most model requests this eval run may make, counting those of the run it resumes. */
  maxCalls?: number;
}

/** `evals/reports/<date>-vN.md`, from every split recorded for the version. */
export function writeVersionReport(version: number): string {
  const all = readRecordings();
  const mine = (["dev", "test"] as const).flatMap((split) =>
    findRuns(all, version, split).map((r) => r.recording),
  );
  const date = mine
    .map((r) => r.meta.completedAt.slice(0, 10))
    .sort()
    .at(-1);
  const file = path.join(EVALS_DIR, "reports", `${date}-v${version}.md`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, versionReport(mine));
  return file;
}

/** The environment, Sim and the workflow the live commands need. */
function connect() {
  loadRootEnvFile();
  const env = loadEnv(["database", "sim"]);
  const workflowId = process.env.SIM_TRIAGE_WORKFLOW_ID;
  if (!workflowId) throw new Error("SIM_TRIAGE_WORKFLOW_ID is not set");
  // Longer than the client default: a self-hosted Sim on a busy laptop can stall for tens of seconds.
  const sim = createSimClient({
    baseUrl: env.SIM_BASE_URL,
    apiKey: env.SIM_API_KEY,
    timeoutMs: 120_000,
  });
  return { env, workflowId, sim };
}

/**
 * Before any model call: is the deployed version really the source its recordings will be keyed on? Returns
 * what a recording says about it, or why it must not be run.
 */
async function checkVersion(
  sim: SimClient,
  workflowId: string,
  version: number,
  source: string | undefined,
) {
  const dir = source ? path.resolve(REPO, source) : WORKFLOW_DIR;
  const deployed = await sim.getVersion(workflowId, version);
  const drift = sourceDrift(deployed, agentSource(dir));
  if (drift.length) {
    return `version ${version} is not the source in ${dir}: ${drift.join(", ")} differ`;
  }
  const hash = sourceHash(dir);
  const other = readRecordings().find(
    (r) => r.recording.meta.workflowVersion === version && r.recording.meta.sourceHash !== hash,
  );
  if (other) return `version ${version} is already recorded for another source: ${other.file}`;
  return { model: deployedModel(deployed), sourceHash: hash };
}

const writeLog = (folder: string, key: string, log: LogDetail) =>
  writeFileSync(path.join(folder, `${key}.json`), `${JSON.stringify(evidenceLog(log), null, 1)}\n`);

const caseLine = (run: CaseRun, scored: CaseScore) =>
  `${scored.pass ? "pass" : "FAIL"} ${run.key} ${run.status} ${scored.outcome ?? "-"} ${scored.disposition ?? "-"} ${run.durationMs ?? "?"} ms, ${run.modelCalls} call(s)`;

export async function runLive(options: LiveOptions): Promise<number> {
  const { env, workflowId, sim } = connect();
  const checked = await checkVersion(sim, workflowId, options.version, options.source);
  if (typeof checked === "string") {
    console.error(checked);
    return 1;
  }
  const header = {
    workflowId,
    workflowVersion: options.version,
    split: options.split,
    ...checked,
  };

  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const store = createEvalStore(prisma);
    const specs = loadSplit(options.split);
    const caseIds = await store.upsertCases(specs, options.split);
    let done: CaseRun[] = [];
    let evalRun: { id: string; startedAt: Date };
    if (options.resume) {
      const opened = await store.openRun(options.resume);
      for (const key of ["workflowVersion", "split", "sourceHash"] as const) {
        if (opened.run[key] !== header[key])
          throw new Error(`the run to resume has another ${key}`);
      }
      done = opened.done;
      evalRun = opened.run;
    } else {
      evalRun = await store.createRun(header);
    }

    const have = new Set(done.map((r) => r.key));
    const todo = specs.filter((s) => !have.has(s.key)).slice(0, options.limit);
    console.info(
      `eval run ${evalRun.id}: v${options.version} ${options.split}, ${header.model}, ${todo.length} to run, ${done.length} recorded`,
    );
    const logs = path.join(
      options.logs ? path.resolve(REPO, options.logs) : LOGS_DIR,
      `v${options.version}-${options.split}`,
    );
    mkdirSync(logs, { recursive: true });
    const spent = done.reduce((n, r) => n + budgetCalls(r), 0);
    const { runs, stopped } = await runCases(todo, {
      sim,
      workflowId,
      version: options.version,
      evalRunId: evalRun.id,
      ...(options.concurrency && { concurrency: options.concurrency }),
      ...(options.intervalMs !== undefined && { startIntervalMs: options.intervalMs }),
      ...(options.maxCalls !== undefined && { maxModelCalls: options.maxCalls - spent }),
      onCase: async (run, log) => {
        const spec = specs.find((s) => s.key === run.key);
        const id = caseIds.get(run.key);
        if (!spec || !id) throw new Error(`unknown case ${run.key}`);
        const scored = scoreCase(spec, run);
        await store.saveResult(evalRun.id, id, run, scored);
        if (log) writeLog(logs, run.key, log);
        console.info(caseLine(run, scored));
      },
    });

    const all = [...done, ...runs];
    console.info(`model calls this invocation: ${runs.reduce((n, r) => n + r.modelCalls, 0)}`);
    const failures = harnessFailures(all);
    if (failures.length) {
      await store.finishRun(evalRun.id, { status: "failed" });
      console.error(`HARNESS FAILED\n${failures.join("\n")}`);
      return 1;
    }
    if (all.length < specs.length) {
      console.error(
        `incomplete: ${all.length}/${specs.length}${stopped ? ` (${stopped})` : ""}. Resume with --resume ${evalRun.id}`,
      );
      return 2;
    }
    const ordered = specs.map((s) => all.find((r) => r.key === s.key) as CaseRun);
    const { metrics } = score(specs, ordered);
    const recording: Recording = {
      meta: {
        evalRunId: evalRun.id,
        ...header,
        startedAt: evalRun.startedAt.toISOString(),
        completedAt: new Date().toISOString(),
      },
      cases: ordered,
      summary: metrics,
    };
    const file = writeRecording(recording);
    const report = writeVersionReport(options.version);
    await store.finishRun(evalRun.id, {
      status: "completed",
      summary: metrics,
      reportPath: path.relative(REPO, report),
    });
    console.info(`recording ${path.relative(REPO, file)}\nreport ${path.relative(REPO, report)}`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

export interface SeriesOptions {
  /** The candidate. */
  version: number;
  /** The baseline it is run beside. */
  against: number;
  runs: number;
  source?: string;
  againstSource?: string;
  /** A series ID: carry it on. Its manifest is in the logs folder. */
  resume?: string;
  logs?: string;
  intervalMs?: number;
  maxCalls?: number;
}

/** What `--resume` needs: written to `<logs>/series.json` before the first model call. */
const manifestSchema = z.strictObject({
  id: z.string(),
  candidate: z.number(),
  baseline: z.number(),
  runs: z.number(),
  /** `v<N>-r<run>` to its eval run ID. */
  evalRunIds: z.record(z.string(), z.string()),
});

/**
 * Every held-out case `runs` times on the candidate and on the baseline, interleaved, one run at a time. One
 * eval run per version and run number. The recordings are written only when all of them are complete.
 */
export async function runSeries(options: SeriesOptions): Promise<number> {
  const { version, against, runs } = options;
  if (version === against) throw new Error("a series compares two different versions");
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive number");
  const { env, workflowId, sim } = connect();
  const versions = [version, against] as const;
  const headers = new Map<number, RunHeader>();
  for (const [v, source] of [
    [version, options.source],
    [against, options.againstSource],
  ] as const) {
    const checked = await checkVersion(sim, workflowId, v, source);
    if (typeof checked === "string") {
      console.error(checked);
      return 1;
    }
    headers.set(v, { workflowId, workflowVersion: v, split: "test", ...checked });
  }
  const logs = options.logs ? path.resolve(REPO, options.logs) : LOGS_DIR;
  const manifestFile = path.join(logs, "series.json");

  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const store = createEvalStore(prisma);
    const specs = loadSplit("test");
    const caseIds = await store.upsertCases(specs, "test");
    const numbers = Array.from({ length: runs }, (_, i) => i + 1);
    const slot = (v: number, run: number) => `v${v}-r${run}`;
    const evalRuns = new Map<string, { id: string; startedAt: Date; done: CaseRun[] }>();
    let id: string;
    if (options.resume) {
      const manifest = manifestSchema.parse(JSON.parse(readFileSync(manifestFile, "utf8")));
      if (
        manifest.id !== options.resume ||
        manifest.candidate !== version ||
        manifest.baseline !== against ||
        manifest.runs !== runs
      ) {
        throw new Error(`${manifestFile} is another series`);
      }
      id = manifest.id;
      for (const v of versions) {
        for (const run of numbers) {
          const evalRunId = manifest.evalRunIds[slot(v, run)];
          if (!evalRunId) throw new Error(`the manifest has no ${slot(v, run)}`);
          const opened = await store.openRun(evalRunId);
          if (opened.run.sourceHash !== headers.get(v)?.sourceHash) {
            throw new Error("the series to resume has another sourceHash");
          }
          evalRuns.set(slot(v, run), { ...opened.run, done: opened.done });
        }
      }
    } else {
      if (existsSync(manifestFile)) {
        throw new Error(`${manifestFile} exists: resume that series, or use another --logs folder`);
      }
      id = randomUUID();
      for (const v of versions) {
        for (const run of numbers) {
          const created = await store.createRun(headers.get(v) as RunHeader);
          evalRuns.set(slot(v, run), { ...created, done: [] });
        }
      }
      mkdirSync(logs, { recursive: true });
      const evalRunIds = Object.fromEntries([...evalRuns].map(([k, r]) => [k, r.id]));
      const manifest = { id, candidate: version, baseline: against, runs, evalRunIds };
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    }

    const of = (v: number, run: number) => {
      const found = evalRuns.get(slot(v, run));
      if (!found) throw new Error(`no eval run ${slot(v, run)}`);
      return found;
    };
    const plan = seriesPlan(specs, versions, runs, (v, run) => of(v, run).id);
    const todo = plan.filter((p) => !of(p.version, p.run).done.some((r) => r.key === p.spec.key));
    const spent = [...evalRuns.values()]
      .flatMap((r) => r.done)
      .reduce((n, r) => n + budgetCalls(r), 0);
    console.info(
      `series ${id}: v${version} against v${against}, ${runs} held-out run(s) each, ${todo.length} to run, ${plan.length - todo.length} recorded`,
    );
    const { runs: made, stopped } = await runPlan(todo, {
      sim,
      workflowId,
      concurrency: 1,
      ...(options.intervalMs !== undefined && { startIntervalMs: options.intervalMs }),
      ...(options.maxCalls !== undefined && { maxModelCalls: options.maxCalls - spent }),
      onCase: async (run, log, planned: PlannedRun) => {
        const target = todo.find((p) => p.evalRunId === planned.evalRunId);
        const caseId = caseIds.get(run.key);
        if (!target || !caseId) throw new Error(`unknown case ${run.key}`);
        const scored = scoreCase(planned.spec, run);
        await store.saveResult(planned.evalRunId, caseId, run, scored);
        of(target.version, target.run).done.push(run);
        if (log) {
          const folder = path.join(logs, `v${target.version}-test-r${target.run}`);
          mkdirSync(folder, { recursive: true });
          writeLog(folder, run.key, log);
        }
        console.info(`v${target.version} run ${target.run}: ${caseLine(run, scored)}`);
      },
    });

    console.info(`model calls this invocation: ${made.reduce((n, r) => n + r.modelCalls, 0)}`);
    const all = [...evalRuns.values()].flatMap((r) => r.done);
    const failures = harnessFailures(all);
    if (failures.length) {
      for (const r of evalRuns.values()) await store.finishRun(r.id, { status: "failed" });
      console.error(`HARNESS FAILED\n${failures.join("\n")}`);
      return 1;
    }
    if (all.length < plan.length) {
      console.error(
        `incomplete: ${all.length}/${plan.length}${stopped ? ` (${stopped})` : ""}. Resume with --resume ${id}`,
      );
      return 2;
    }
    const completedAt = new Date().toISOString();
    for (const v of versions) {
      for (const run of numbers) {
        const evalRun = of(v, run);
        const ordered = specs.map((s) => evalRun.done.find((r) => r.key === s.key) as CaseRun);
        const { metrics } = score(specs, ordered);
        const file = writeRecording({
          meta: {
            evalRunId: evalRun.id,
            ...(headers.get(v) as RunHeader),
            startedAt: evalRun.startedAt.toISOString(),
            completedAt,
            series: { id, run, of: runs },
          },
          cases: ordered,
          summary: metrics,
        });
        console.info(`recording ${path.relative(REPO, file)}`);
        await store.finishRun(evalRun.id, { status: "completed", summary: metrics });
      }
    }
    for (const v of versions) {
      console.info(`report ${path.relative(REPO, writeVersionReport(v))}`);
    }
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

export async function promoteLive(approvalId: string) {
  loadRootEnvFile();
  const env = loadEnv(["database", "sim"]);
  const sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    return await promote({ prisma, sim }, approvalId);
  } finally {
    await prisma.$disconnect();
  }
}

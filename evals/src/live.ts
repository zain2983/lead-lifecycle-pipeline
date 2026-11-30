import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { scoreCase } from "../scorers/case.ts";
import { score } from "../scorers/metrics.ts";
import { EVALS_DIR, loadSplit, type Split } from "./dataset.ts";
import { promote } from "./promote.ts";
import type { CaseRun, Recording } from "./record.ts";
import { findRecording, readRecordings, writeRecording } from "./recordings.ts";
import { versionReport } from "./report.ts";
import { harnessFailures, runCases } from "./runner.ts";
import { agentSource, deployedModel, sourceDrift, sourceHash, WORKFLOW_DIR } from "./source.ts";
import { createEvalStore } from "./store.ts";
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
}

/** `evals/reports/<date>-vN.md`, from every split recorded for the version. */
export function writeVersionReport(version: number): string {
  const all = readRecordings();
  const mine = (["dev", "test"] as const).flatMap(
    (split) => findRecording(all, version, split)?.recording ?? [],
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

export async function runLive(options: LiveOptions): Promise<number> {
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
  const dir = options.source ? path.resolve(REPO, options.source) : WORKFLOW_DIR;

  // Before any model call: is the deployed version really the source the recording will be keyed on?
  const deployed = await sim.getVersion(workflowId, options.version);
  const drift = sourceDrift(deployed, agentSource(dir));
  if (drift.length) {
    console.error(
      `version ${options.version} is not the source in ${dir}: ${drift.join(", ")} differ`,
    );
    return 1;
  }
  const hash = sourceHash(dir);
  const other = readRecordings().find(
    (r) =>
      r.recording.meta.workflowVersion === options.version && r.recording.meta.sourceHash !== hash,
  );
  if (other) {
    console.error(
      `version ${options.version} is already recorded for another source: ${other.file}`,
    );
    return 1;
  }
  const header = {
    workflowId,
    workflowVersion: options.version,
    split: options.split,
    model: deployedModel(deployed),
    sourceHash: hash,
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
    const logs = path.join(LOGS_DIR, `v${options.version}-${options.split}`);
    mkdirSync(logs, { recursive: true });
    const { runs, stopped } = await runCases(todo, {
      sim,
      workflowId,
      version: options.version,
      evalRunId: evalRun.id,
      ...(options.concurrency && { concurrency: options.concurrency }),
      ...(options.intervalMs !== undefined && { startIntervalMs: options.intervalMs }),
      onCase: async (run, log) => {
        const spec = specs.find((s) => s.key === run.key);
        const id = caseIds.get(run.key);
        if (!spec || !id) throw new Error(`unknown case ${run.key}`);
        const scored = scoreCase(spec, run);
        await store.saveResult(evalRun.id, id, run, scored);
        if (log) {
          writeFileSync(
            path.join(logs, `${run.key}.json`),
            `${JSON.stringify(evidenceLog(log), null, 1)}\n`,
          );
        }
        console.info(
          `${scored.pass ? "pass" : "FAIL"} ${run.key} ${run.status} ${scored.outcome ?? "-"} ${scored.disposition ?? "-"} ${run.durationMs ?? "?"} ms, ${run.modelCalls} call(s)`,
        );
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

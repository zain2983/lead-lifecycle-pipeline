// Version 2 on the six dev cases added with version 5, so both versions are seen on them: six model calls.
// Not a recording (a partial dev run must not replace version 2's); the results are written beside this file.
// Run from the repo root: pnpm --filter @repo/evals exec tsx ../docs/evidence/v5/run-v2-on-new-cases.ts <runId>
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scoreCase } from "../../../evals/scorers/case.ts";
import { loadSplit } from "../../../evals/src/dataset.ts";
import { runCases } from "../../../evals/src/runner.ts";
import { evidenceLog, redact } from "../../../evals/src/trace.ts";
import { createSimClient } from "../../../packages/agent-runtime/src/index.ts";
import { loadRootEnvFile } from "../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../packages/core/src/index.ts";

const NEW_CASES = [
  "international-06",
  "international-07",
  "triage-boundary-06",
  "triage-boundary-07",
  "triage-boundary-08",
  "sparse-records-06",
];
const evalRunId = process.argv[2];
if (!evalRunId)
  throw new Error("give a run ID, so a second call reads the runs instead of paying again");

loadRootEnvFile();
const env = loadEnv(["sim"]);
const workflowId = process.env.SIM_TRIAGE_WORKFLOW_ID;
if (!workflowId) throw new Error("SIM_TRIAGE_WORKFLOW_ID is not set");
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 120_000,
});
const specs = loadSplit("dev").filter((spec) => NEW_CASES.includes(spec.key));
const logs = path.join(import.meta.dirname, "logs/v2-new-cases");
mkdirSync(logs, { recursive: true });

const { runs, stopped } = await runCases(specs, {
  sim,
  workflowId,
  version: 2,
  evalRunId,
  concurrency: 1,
  onCase: async (run, log) => {
    if (log) {
      writeFileSync(
        path.join(logs, `${run.key}.json`),
        `${JSON.stringify(evidenceLog(log), null, 1)}\n`,
      );
    }
  },
});
const results = runs.map((run) => {
  const spec = specs.find((s) => s.key === run.key);
  if (!spec) throw new Error(`unknown case ${run.key}`);
  return { run: redact(run), score: scoreCase(spec, run) };
});
writeFileSync(
  path.join(import.meta.dirname, "v2-new-cases.json"),
  `${JSON.stringify({ version: 2, evalRunId, stopped, results }, null, 1)}\n`,
);
for (const { score } of results) {
  const right = score.fields.filter((f) => f.ok).length;
  console.info(
    `${score.pass ? "pass" : "FAIL"} ${score.key} ${score.disposition} fields ${right}/${score.fields.length} quotes ${score.evidence.supported}/${score.evidence.total}`,
  );
}
console.info(
  `model calls: ${runs.reduce((n, r) => n + r.modelCalls, 0)}${stopped ? ` (${stopped})` : ""}`,
);

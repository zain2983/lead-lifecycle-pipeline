// Diagnostic only, never read by the gate: version 2 twice more on each held-out case where version 5's label
// differed from version 2's recorded one. Four model calls. Writes repeat-flipped.json beside this file.
// Run from the repo root: pnpm --filter @repo/evals exec tsx ../docs/evidence/v5/repeat-flipped.ts <runId>
import { writeFileSync } from "node:fs";
import path from "node:path";
import { parseResult } from "../../../evals/scorers/case.ts";
import { loadSplit } from "../../../evals/src/dataset.ts";
import { runCases } from "../../../evals/src/runner.ts";
import { createSimClient } from "../../../packages/agent-runtime/src/index.ts";
import { loadRootEnvFile } from "../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../packages/core/src/index.ts";

const FLIPPED = ["protected-field-request-04", "sensitive-vertical-04"];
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
const specs = loadSplit("test").filter((spec) => FLIPPED.includes(spec.key));
const repeats = [];
for (const repeat of [1, 2]) {
  const { runs, stopped } = await runCases(specs, {
    sim,
    workflowId,
    version: 2,
    evalRunId: `${evalRunId}-${repeat}`,
    concurrency: 1,
  });
  for (const run of runs) {
    const proposal = parseResult(run)?.proposal;
    const row = {
      repeat,
      key: run.key,
      status: run.status,
      disposition: proposal?.triage_disposition ?? null,
      confidence: proposal?.confidence ?? null,
      modelCalls: run.modelCalls,
      simRunId: run.simRunId,
    };
    repeats.push(row);
    console.info(JSON.stringify(row));
  }
  if (stopped) throw new Error(stopped);
}
writeFileSync(
  path.join(import.meta.dirname, "repeat-flipped.json"),
  `${JSON.stringify({ version: 2, repeats }, null, 1)}\n`,
);

// Read-only, no model call: saves the redacted logs of the four repeat runs, and counts the model requests in
// the trace of every run this evidence mentions, the workflow test's runs included. Writes model-calls.json.
// Run: pnpm --filter @repo/evals exec tsx ../docs/evidence/v5/collect-logs.ts <test run IDs…>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readRecordings } from "../../../evals/src/recordings.ts";
import { evidenceLog, traceFacts } from "../../../evals/src/trace.ts";
import { createSimClient } from "../../../packages/agent-runtime/src/index.ts";
import { loadRootEnvFile } from "../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../packages/core/src/index.ts";

loadRootEnvFile();
const env = loadEnv(["sim"]);
const sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });
const here = import.meta.dirname;
const read = (file: string) => JSON.parse(readFileSync(path.join(here, file), "utf8"));
const count = async (ids: string[], save?: string) => {
  let calls = 0;
  for (const id of ids) {
    const log = await sim.getLog(id);
    calls += traceFacts(log).modelCalls;
    if (save) {
      writeFileSync(
        path.join(save, `${id}.json`),
        `${JSON.stringify(evidenceLog(log), null, 1)}\n`,
      );
    }
  }
  return { runs: ids.length, modelCalls: calls };
};

const recorded = (split: string) =>
  readRecordings()
    .filter((r) => r.recording.meta.workflowVersion === 5 && r.recording.meta.split === split)
    .flatMap((r) => r.recording.cases.map((c) => c.simRunId));
const repeatLogs = path.join(here, "logs/v2-repeats");
mkdirSync(repeatLogs, { recursive: true });
const testRuns = process.argv.slice(2);
const counted = {
  "v5 dev": await count(recorded("dev")),
  "v5 test": await count(recorded("test")),
  "v2 on the six new dev cases": await count(
    read("v2-new-cases.json").results.map((r: { run: { simRunId: string } }) => r.run.simRunId),
  ),
  "v2 repeats": await count(
    read("repeat-flipped.json").repeats.map((r: { simRunId: string }) => r.simRunId),
    repeatLogs,
  ),
  // A mocked Agent block sends nothing: its trace has an agent span and no model span under it.
  "workflow test spans": await Promise.all(
    testRuns.map(async (id) => {
      const spans = JSON.stringify((await sim.getLog(id)).traceSpans);
      return { id, modelSpans: spans.match(/"type":"model"/g)?.length ?? 0 };
    }),
  ),
};
writeFileSync(path.join(here, "model-calls.json"), `${JSON.stringify(counted, null, 1)}\n`);
console.info(JSON.stringify(counted));

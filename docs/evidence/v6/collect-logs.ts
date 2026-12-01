// Read-only, no model call: counts the model requests in the trace of every run this evidence mentions, read
// back from Sim, the workflow test's runs included. Writes model-calls.json.
// Run: pnpm --filter @repo/evals exec tsx ../docs/evidence/v6/collect-logs.ts <test run IDs…>
import { writeFileSync } from "node:fs";
import path from "node:path";
import { readRecordings } from "../../../evals/src/recordings.ts";
import { traceFacts } from "../../../evals/src/trace.ts";
import { createSimClient } from "../../../packages/agent-runtime/src/index.ts";
import { loadRootEnvFile } from "../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../packages/core/src/index.ts";

loadRootEnvFile();
const env = loadEnv(["sim"]);
const sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });

const mine = readRecordings()
  .map((r) => r.recording)
  .filter(({ meta }) => meta.workflowVersion === 6 || meta.series !== undefined);

const counted: Record<string, { runs: number; modelCalls: number }> = {};
for (const { meta, cases } of mine) {
  const name = `v${meta.workflowVersion} ${meta.split}${meta.series ? ` run ${meta.series.run}` : ""}`;
  let modelCalls = 0;
  for (const run of cases) modelCalls += traceFacts(await sim.getLog(run.simRunId)).modelCalls;
  counted[name] = { runs: cases.length, modelCalls };
}
// A mocked Agent block sends nothing: its trace has an agent span and no model span under it.
const tests = await Promise.all(
  process.argv.slice(2).map(async (id) => {
    const spans = JSON.stringify((await sim.getLog(id)).traceSpans);
    return { id, modelSpans: spans.match(/"type":"model"/g)?.length ?? 0 };
  }),
);
const total =
  Object.values(counted).reduce((n, c) => n + c.modelCalls, 0) +
  tests.reduce((n, t) => n + t.modelSpans, 0);
const out = { total, recordings: counted, "workflow test spans": tests };
writeFileSync(
  path.join(import.meta.dirname, "model-calls.json"),
  `${JSON.stringify(out, null, 1)}\n`,
);
console.info(JSON.stringify(out));

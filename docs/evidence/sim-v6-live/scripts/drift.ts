// Is deployed version 6 (SIM_TRIAGE_WORKFLOW_VERSION) the source in sim/lead-triage? Read-only; no model call. Run from evals/.
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { agentSource, deployedModel, sourceDrift, sourceHash, WORKFLOW_DIR } from "./src/source.ts";

loadRootEnvFile();
const env = loadEnv(["sim", "simTriage"]);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 120_000,
});
const version = await sim.getVersion(env.SIM_TRIAGE_WORKFLOW_ID, env.SIM_TRIAGE_WORKFLOW_VERSION);
console.log(
  JSON.stringify({
    at: new Date().toISOString(),
    workflowId: env.SIM_TRIAGE_WORKFLOW_ID,
    version: env.SIM_TRIAGE_WORKFLOW_VERSION,
    isActive: version.isActive,
    model: deployedModel(version),
    localSourceHash: sourceHash(WORKFLOW_DIR),
    drift: sourceDrift(version, agentSource(WORKFLOW_DIR)),
  }),
);

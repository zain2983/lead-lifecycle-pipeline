// The same triage job again (a replay), then a second resume of the real, finished pause point. Run from
// apps/worker after copying this file there: `cp ../../docs/evidence/phase-5/scripts/replay.ts zz-replay.ts && pnpm exec tsx zz-replay.ts`.
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { createTriageHandler, triageDepsFromEnv } from "./src/triage.ts";

loadRootEnvFile(import.meta.dirname);
const env = loadEnv(["database", "hubspotTokenRefresh", "hubspotApi", "sim", "simTriage"]);
const prisma = createPrismaClient(env.DATABASE_URL);
const sim = createSimClient({ baseUrl: env.SIM_BASE_URL, apiKey: env.SIM_API_KEY });
const [job] = await prisma.$queryRaw<{ id: string; data: unknown }[]>`
  SELECT id::text, data FROM pgboss.job WHERE name = 'triage' AND state = 'completed'`;
const handler = createTriageHandler({
  ...triageDepsFromEnv(env, prisma),
  sim: {
    sim,
    workflowId: env.SIM_TRIAGE_WORKFLOW_ID,
    version: env.SIM_TRIAGE_WORKFLOW_VERSION,
    portalId: env.SIM_TRIAGE_PORTAL_ID,
  },
});
console.log("replayed job outcome:", JSON.stringify(await handler(job as never)));
const run = await prisma.agentRun.findFirstOrThrow({ include: { approval: true } });
console.log("agent_run rows:", await prisma.agentRun.count());
const refused = async (label: string, call: Promise<unknown>) =>
  call.then(
    () => console.log(label, "ACCEPTED (unexpected)"),
    (e: { status?: number; detailCode?: string; message: string }) =>
      console.log(label, "->", e.status, e.detailCode ?? "", e.message),
  );
await refused(
  "execute with the same X-Run-Id",
  sim.execute(run.workflowId, {
    runId: run.proposalRunId,
    version: run.workflowVersion,
    input: { contactId: "609146473202", mode: "propose" },
  }),
);
await refused(
  "second resume of the pause point",
  sim.resume(run.workflowId, run.proposalRunId, {
    contextId: run.approval?.simContextId ?? "",
    input: { approved: true },
  }),
);
for (const id of [run.proposalRunId, run.resumeRunId ?? ""]) {
  const status = await sim.getRun(run.workflowId, id, { includeOutput: false });
  console.log(
    "run",
    id,
    status.status,
    "version",
    status.version,
    "cost",
    status.cost?.total,
    "ms",
    status.durationMs,
  );
}
await prisma.$disconnect();

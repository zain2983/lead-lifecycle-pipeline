// After a decision: what Sim holds for each run in the database, then the same event ID executed again and
// the finished pause point resumed again. Starts nothing and writes nothing if Sim refuses, as it should.
// Run from apps/worker: cp ../../docs/evidence/lead-v7-live/scripts/after.ts zz-after.ts && pnpm exec tsx zz-after.ts
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";

loadRootEnvFile(import.meta.dirname);
const env = loadEnv(["database", "sim"]);
const prisma = createPrismaClient(env.DATABASE_URL);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 60_000,
});
const refused = async (label: string, call: Promise<unknown>) =>
  call.then(
    () => console.log(new Date().toISOString(), label, "-> ACCEPTED (unexpected)"),
    (e: { status?: number; message: string }) =>
      console.log(new Date().toISOString(), label, "->", e.status, e.message),
  );
const runs = await prisma.agentRun.findMany({
  orderBy: { startedAt: "asc" },
  include: { approval: true, lead: { select: { hubspotContactId: true } } },
});
for (const run of runs) {
  console.log(`\n== contact ${run.lead.hubspotContactId}, run ${run.proposalRunId}`);
  for (const id of [run.proposalRunId, run.resumeRunId]) {
    if (!id) continue;
    const s = await sim.getRun(run.workflowId, id, { includeOutput: false });
    console.log(
      "run",
      id,
      s.status,
      "version",
      s.version,
      "cost",
      s.cost?.total,
      "ms",
      s.durationMs,
    );
  }
  await refused(
    "execute with the same X-Run-Id",
    sim.execute(run.workflowId, {
      runId: run.proposalRunId,
      version: run.workflowVersion,
      input: { contactId: String(run.lead.hubspotContactId), mode: "propose" },
    }),
  );
  await refused(
    "second resume of the pause point",
    sim.resume(run.workflowId, run.proposalRunId, {
      contextId: run.approval?.simContextId ?? "",
      input: { approved: true },
    }),
  );
}
await prisma.$disconnect();

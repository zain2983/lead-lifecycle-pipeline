// One-off: rebuild, in the local phase6 database, the rejected approval of the Phase 5 live run (evidence 07),
// from that run's own Sim log. The decision itself happened in database phase5 on 2026-11-29.
import { approvalDiffSchema, createSimClient } from "@repo/agent-runtime";
import { decideApproval, recordPendingApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";

loadRootEnvFile();
const env = loadEnv(["database", "sim"]);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 120_000,
});
const prisma = createPrismaClient(env.DATABASE_URL);
const runId = "triage_0a43a21fe514c25573f0c7ccdabff70a1f058d4309fff6928f3e55af6b716508";
const workflowId = process.env.SIM_TRIAGE_WORKFLOW_ID ?? "";
type Span = { name: string; blockId?: string; output?: { result?: unknown }; children?: Span[] };
const all = (s: Span[]): Span[] => s.flatMap((x) => [x, ...all(x.children ?? [])]);
const spans = all((await sim.getLog(runId)).traceSpans as unknown as Span[]);
const policy = spans.find((s) => s.name === "Policy")?.output?.result;
const approvalBlock = spans.find((s) => s.name === "Approval")?.blockId ?? "";
const diff = approvalDiffSchema.parse(policy);
const lead = await prisma.lead.create({
  data: {
    source: "hubspot_direct",
    submittedAt: new Date("2026-11-28T20:52:45Z"),
    submittedTimeZone: "UTC",
    submittedAtLocal: "2026-11-28T20:52:45+00:00",
    hubspotPortalId: 248175909n,
    hubspotContactId: BigInt(diff.contactId ?? 0),
  },
});
await prisma.agentRun.create({
  data: {
    leadId: lead.id,
    workflowId,
    workflowVersion: 1,
    mode: "propose",
    proposalRunId: runId,
    inputHash: "reconstructed",
    status: "pending",
  },
});
const recorded = await recordPendingApproval(prisma, {
  workflowId,
  proposalRunId: runId,
  contextId: approvalBlock,
  diff,
});
if (!("approvalId" in recorded)) throw new Error(JSON.stringify(recorded));
console.log(
  recorded,
  await decideApproval(prisma, recorded.approvalId, {
    approved: false,
    approver: "reconstructed from Phase 5 evidence 07",
    comment: "Phase 5 rejection check",
  }),
);
await prisma.$disconnect();

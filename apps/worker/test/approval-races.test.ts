import { decideApproval, recordPendingApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type SyncDeps, syncAgentRuns } from "../src/approvals.ts";
import { startProposalRun } from "../src/propose.ts";
import { CHANGES, cleanupPortal, fakeSim, PROPOSAL, seedLead } from "./helpers/fake-sim.ts";

// QA pass 5, check 2: approve twice, approve after reject, a replayed notification, a decision that arrives
// after the run ended, and a `written` answer that no approval backs. First decision wins; nothing writes twice.
const portalId = 900000581n;
const contactId = 5810001n;

let prisma: PrismaClient;
let sim: ReturnType<typeof fakeSim>;
let deps: SyncDeps;
let runId: string;
let leadId: string;

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await cleanupPortal(prisma, portalId);
  await prisma.$disconnect();
});
beforeEach(async () => {
  await cleanupPortal(prisma, portalId);
  const { lead, event, key } = await seedLead(prisma, portalId, contactId);
  leadId = lead.id;
  sim = fakeSim();
  const scoped = prisma.$extends({
    query: {
      agentRun: {
        findMany: ({ args, query }) =>
          query({ ...args, where: { AND: [args.where ?? {}, { leadId }] } }),
      },
      approval: {
        findMany: ({ args, query }) =>
          query({ ...args, where: { AND: [args.where ?? {}, { agentRun: { leadId } }] } }),
      },
    },
  }) as unknown as PrismaClient;
  deps = { prisma: scoped, sim: sim.client, log: () => {} };
  const started = await startProposalRun(
    { prisma, sim: sim.client, workflowId: "wf-triage", version: 1, portalId },
    { leadId, portalId, contactId, crmEventId: event.id, crmEventKey: key },
  );
  if (started.propose !== "started") throw new Error("not started");
  runId = started.runId;
});

const run = async () => {
  const found = await prisma.agentRun.findUniqueOrThrow({
    where: { proposalRunId: runId },
    include: { approval: true, lead: true },
  });
  if (!found.lead) throw new Error("not a lead run");
  return { ...found, lead: found.lead };
};
async function pause() {
  sim.set(runId, "paused");
  await syncAgentRuns(deps);
  const { approval } = await run();
  if (!approval) throw new Error("no approval");
  return approval;
}
const decide = (id: string, approved: boolean) =>
  decideApproval(prisma, id, { approved, approver: "test admin" });
const notification = (disposition = "qualified") => ({
  workflowId: "wf-triage",
  proposalRunId: runId,
  contextId: "ctx-approval",
  diff: {
    contactId: String(contactId),
    proposal: { ...PROPOSAL, triage_disposition: disposition as "qualified" },
    checks: [],
    changes: CHANGES,
  },
});

describe("approvals: the first decision wins", () => {
  it("approve after reject is refused: Sim is resumed once, with `approved: false`", async () => {
    const approval = await pause();
    expect(await decide(approval.id, false)).toBe("decided");
    expect(await decide(approval.id, true)).toBe("already_decided");
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(1);
    expect(sim.resumes[0]?.input).toMatchObject({ approved: false });
    const done = await run();
    expect(done.approval).toMatchObject({ decision: "rejected" });
    expect(done.lead.triageDisposition).toBeNull();
  });

  it("a replayed notification never reopens or replaces a decided approval", async () => {
    const approval = await pause();
    await decide(approval.id, false);
    // The same notification again, then one that names another disposition: both find the existing row.
    for (const disposition of ["qualified", "spam"]) {
      expect(await recordPendingApproval(prisma, notification(disposition))).toEqual({
        outcome: "exists",
        approvalId: approval.id,
      });
    }
    const after = await run();
    expect(after.approval).toMatchObject({ id: approval.id, decision: "rejected" });
    const shown = after.approval?.diff as { proposal: { triage_disposition: string } };
    expect(shown.proposal.triage_disposition).toBe("qualified");
    expect(await prisma.approval.count({ where: { agentRunId: after.id } })).toBe(1);
  });

  it("a notification naming another run's workflow or contact stores nothing", async () => {
    expect(
      await recordPendingApproval(prisma, { ...notification(), workflowId: "wf-other" }),
    ).toMatchObject({
      outcome: "mismatch",
    });
    const other = notification();
    other.diff.contactId = "999";
    expect(await recordPendingApproval(prisma, other)).toMatchObject({ outcome: "mismatch" });
    expect((await run()).approval).toBeNull();
  });

  it("a decision that arrives after Sim ended the run resumes nothing and writes nothing", async () => {
    const approval = await pause();
    // The run was cancelled (or timed out) on Sim's side while the person was reading.
    sim.set(runId, "cancelled");
    await decide(approval.id, true);
    await syncAgentRuns(deps);
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(0);
    const done = await run();
    expect(done.status).toBe("cancelled");
    expect(done.lead.triageDisposition).toBeNull();
  });

  it("a late notification for a run that already ended opens no pending approval", async () => {
    sim.set(runId, "cancelled");
    await syncAgentRuns(deps);
    expect((await run()).status).toBe("cancelled");
    await recordPendingApproval(prisma, notification());
    // Nobody can act on it: the console would list it as pending for ever.
    expect((await run()).approval).toBeNull();
  });

  it("an approval decided for run A resumes only run A", async () => {
    const approval = await pause();
    // A second run on the same lead; its approval stays undecided.
    const second = await prisma.agentRun.create({
      data: {
        leadId,
        workflowId: "wf-triage",
        workflowVersion: 1,
        mode: "propose",
        proposalRunId: `${runId}-b`,
        inputHash: "0".repeat(64),
        status: "paused",
      },
    });
    const first = sim.runs.get(runId);
    if (!first) throw new Error("no run");
    sim.runs.set(`${runId}-b`, { ...first });
    await decide(approval.id, true);
    await syncAgentRuns(deps);
    expect(sim.resumes.map((r) => r.runId)).toEqual([runId]);
    // The worker recorded run B's own approval from its pause point; nobody has decided it.
    const other = await prisma.approval.findUnique({ where: { agentRunId: second.id } });
    expect(other).toMatchObject({ decision: null, resumedAt: null });
  });

  it("a `written` answer after a rejection sets no disposition", async () => {
    const approval = await pause();
    await decide(approval.id, false);
    await syncAgentRuns(deps);
    // Sim's output is data: make the finished run claim it wrote.
    for (const candidate of sim.runs.values()) {
      candidate.output = {
        data: {
          outcome: "written",
          mode: "propose",
          contactId: String(contactId),
          proposal: PROPOSAL,
          checks: [],
          changes: CHANGES,
        },
      };
    }
    await prisma.agentRun.update({ where: { proposalRunId: runId }, data: { status: "paused" } });
    await syncAgentRuns(deps);
    const done = await run();
    expect(done.lead.triageDisposition).toBeNull();
    expect(done.lead.dispositionAt).toBeNull();
  });
});

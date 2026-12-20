import { decideApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  LOST_RUN_AFTER_MS,
  LOST_RUN_ERROR,
  type SyncDeps,
  syncAgentRuns,
} from "../src/approvals.ts";
import { startProposalRun } from "../src/propose.ts";
import { CHANGES, cleanupPortal, fakeSim, PROPOSAL, seedLead } from "./helpers/fake-sim.ts";

// The worker's approval loop against a real Postgres and a fake Sim (PLAN Phase 5, steps 5 and 6).
const portalId = 900000552n;
const contactId = 5520001n;

let prisma: PrismaClient;
let sim: ReturnType<typeof fakeSim>;
let deps: SyncDeps;
let logged: Record<string, unknown>[];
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
  logged = [];
  // Only this suite's rows: other suites share the database.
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
  deps = { prisma: scoped, sim: sim.client, log: (line) => void logged.push(line) };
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
  // A lead's run: its link is set (a ticket's run has none).
  if (!found.lead) throw new Error("not a lead run");
  return { ...found, lead: found.lead };
};
async function pauseAndRecord() {
  sim.set(runId, "paused");
  await syncAgentRuns(deps);
  const { approval } = await run();
  if (!approval) throw new Error("no approval");
  return approval;
}
const approve = (id: string, approved = true) =>
  decideApproval(prisma, id, { approved, approver: "test admin", comment: "ok" });

describe("syncAgentRuns", () => {
  it("records the approval from the paused run when the notification was lost", async () => {
    const approval = await pauseAndRecord();
    expect(approval).toMatchObject({ simContextId: "ctx-approval", decision: null });
    expect(approval.diff).toMatchObject({
      contactId: String(contactId),
      proposal: PROPOSAL,
      changes: CHANGES,
    });
    expect(await run()).toMatchObject({
      status: "paused",
      proposedDisposition: "qualified",
      confidence: 0.9,
    });
    await syncAgentRuns(deps);
    expect(await prisma.approval.count({ where: { agentRun: { leadId } } })).toBe(1);
    expect(sim.resumes).toHaveLength(0);
  });

  it("waits while nobody has decided, and a proposal never sets the lead's disposition", async () => {
    await pauseAndRecord();
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(0);
    expect((await run()).lead.triageDisposition).toBeNull();
  });

  it("resumes an approval once, stores Sim's resume run ID and finishes the run", async () => {
    const approval = await pauseAndRecord();
    expect(await approve(approval.id)).toBe("decided");
    await syncAgentRuns(deps);
    await syncAgentRuns(deps);
    expect(sim.resumes).toEqual([{ runId, input: { approved: true, comment: "ok" } }]);
    expect(sim.requests.find((r) => r.path.endsWith("/resume"))?.body).toEqual({
      contextId: "ctx-approval",
      input: { approved: true, comment: "ok" },
    });
    const done = await run();
    expect(done.resumeRunId).toMatch(/^resume-1-/);
    expect(done.approval?.resumedAt).toBeInstanceOf(Date);
    expect(done).toMatchObject({
      status: "completed",
      output: { outcome: "written" },
      latencyMs: 1200,
    });
    expect(done.lead.triageDisposition).toBe("qualified");
    expect(done.lead.dispositionAt).toBeInstanceOf(Date);
  });

  it("resumes a rejection with approved false and sets no disposition", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id, false);
    await syncAgentRuns(deps);
    expect(sim.resumes[0]?.input).toMatchObject({ approved: false });
    const done = await run();
    expect(done).toMatchObject({ status: "completed", output: { outcome: "rejected" } });
    expect(done.lead.triageDisposition).toBeNull();
  });

  it("double approve: the second decision is refused and Sim is resumed once", async () => {
    const approval = await pauseAndRecord();
    const both = await Promise.all([approve(approval.id), approve(approval.id, false)]);
    expect(both.sort()).toEqual(["already_decided", "decided"]);
    await syncAgentRuns(deps);
    expect(await approve(approval.id)).toBe("already_decided");
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(1);
    await expect(
      deps.sim.resume("wf-triage", runId, { contextId: "ctx-approval" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(sim.resumes).toHaveLength(1);
  });

  it("lost resume answer: the next pass sees the run moved on and never resumes again", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    sim.hooks.afterResume = () => {
      throw new TypeError("fetch failed");
    };
    await syncAgentRuns(deps);
    expect(logged.map((l) => l.msg)).toContain("resume outcome unknown: will look again");
    sim.hooks.afterResume = undefined;
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(1);
    const done = await run();
    expect(done.approval?.resumedAt).toBeInstanceOf(Date);
    // Sim's resume run ID was in the lost answer.
    expect(done.resumeRunId).toBeNull();
    expect(done.status).toBe("completed");
  });

  it("keeps a 409 for a still-paused run for the next pass", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    const refusing: SyncDeps = {
      ...deps,
      sim: {
        getRun: deps.sim.getRun.bind(deps.sim),
        resume: async () => {
          sim.set(runId, "running");
          try {
            return await sim.client.resume("wf-triage", runId, { contextId: "ctx-approval" });
          } finally {
            sim.set(runId, "paused");
          }
        },
      },
    };
    await syncAgentRuns(refusing);
    expect((await run()).approval?.resumedAt).toBeNull();
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(1);
  });

  it("never sets a disposition from a `written` result that nobody approved", async () => {
    // Sim's output is data: a run that says `written` without an approval row decided nothing.
    const finished = sim.runs.get(runId);
    if (!finished) throw new Error("no run");
    finished.status = "completed";
    finished.output = {
      data: {
        outcome: "written",
        mode: "propose",
        contactId: String(contactId),
        proposal: PROPOSAL,
        checks: [],
        changes: CHANGES,
      },
    };
    await syncAgentRuns(deps);
    const done = await run();
    expect(done.status).toBe("completed");
    expect(done.lead.triageDisposition).toBeNull();
    expect(done.lead.dispositionAt).toBeNull();
    expect(logged.map((l) => l.msg)).toContain("disposition not set");
  });

  it("never sets a disposition other than the one the person approved", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    await syncAgentRuns(deps);
    const finished = sim.runs.get(runId);
    if (!finished) throw new Error("no run");
    // The resume answered `written` for what was shown; make Sim's output name another value.
    for (const candidate of sim.runs.values()) {
      candidate.output = {
        data: {
          outcome: "written",
          mode: "propose",
          contactId: String(contactId),
          proposal: { ...PROPOSAL, triage_disposition: "spam" },
          checks: [],
          changes: CHANGES,
        },
      };
    }
    await prisma.agentRun.update({ where: { proposalRunId: runId }, data: { status: "paused" } });
    await syncAgentRuns(deps);
    // The approved value stays; the other one is refused and said so.
    expect((await run()).lead.triageDisposition).toBe("qualified");
    expect(logged.map((l) => l.msg)).toContain("disposition not set");
  });

  const later = () => ({ ...deps, now: () => new Date(Date.now() + LOST_RUN_AFTER_MS) });

  it("closes a decided approval's run that Sim lost, after the grace period, and stops asking", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    sim.runs.delete(runId);
    await syncAgentRuns(deps);
    expect(logged.map((l) => l.msg)).toContain("decided approval: Sim doesn't have the run");
    expect((await run()).status).toBe("paused");

    await syncAgentRuns(later());
    const done = await run();
    expect(done).toMatchObject({ status: "failed", error: { message: LOST_RUN_ERROR } });
    // Nothing was resumed, and nothing was written.
    expect(done.approval?.resumedAt).toBeNull();
    expect(done.lead.triageDisposition).toBeNull();
    expect(sim.resumes).toHaveLength(0);
    expect(logged.map((l) => l.msg)).toContain("Sim no longer has the run: closed as failed");

    const asked = sim.requests.length;
    await syncAgentRuns(later());
    expect(sim.requests.length).toBe(asked);
  });

  it("closes a resumed run that Sim lost, after the grace period", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    await prisma.approval.update({ where: { id: approval.id }, data: { resumedAt: new Date() } });
    sim.runs.delete(runId);
    await syncAgentRuns(deps);
    expect((await run()).status).toBe("paused");
    await syncAgentRuns(later());
    expect(await run()).toMatchObject({ status: "failed", error: { message: LOST_RUN_ERROR } });
  });

  it("never closes a run because Sim doesn't answer", async () => {
    const approval = await pauseAndRecord();
    await approve(approval.id);
    const down: SyncDeps = {
      ...later(),
      sim: {
        getRun: async () => {
          throw new TypeError("fetch failed");
        },
        resume: deps.sim.resume.bind(deps.sim),
      },
    };
    await syncAgentRuns(down);
    const kept = await run();
    expect(kept.status).toBe("paused");
    expect(kept.approval?.resumedAt).toBeNull();
    await syncAgentRuns(deps);
    expect(sim.resumes).toHaveLength(1);
  });

  it("stores the end of a run that never paused", async () => {
    sim.set(runId, "failed");
    await syncAgentRuns(deps);
    expect(await run()).toMatchObject({ status: "failed", approval: null });
  });
});

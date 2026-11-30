import { SimApiError, SimOutcomeUnknownError, triageRunId } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type ProposeDeps, startProposalRun } from "../src/propose.ts";
import { cleanupPortal, fakeSim, seedLead } from "./helpers/fake-sim.ts";

// The triage job's Sim step against a real Postgres and a fake Sim (PLAN Phase 5, steps 4 and 6).
const portalId = 900000551n;
const contactId = 5510001n;

let prisma: PrismaClient;
let sim: ReturnType<typeof fakeSim>;
let deps: ProposeDeps;
let input: Parameters<typeof startProposalRun>[1];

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
  sim = fakeSim();
  deps = { prisma, sim: sim.client, workflowId: "wf-triage", version: 1, portalId };
  input = { leadId: lead.id, portalId, contactId, crmEventId: event.id, crmEventKey: key };
});

const runsInDb = () => prisma.agentRun.findMany({ where: { leadId: input.leadId } });
const executes = () => sim.requests.filter((r) => r.path.endsWith("/execute"));

describe("startProposalRun", () => {
  it("writes the AgentRun before calling Sim, then returns without waiting for the run", async () => {
    let rowAtExecute: string | undefined;
    sim.hooks.afterExecute = async (runId) => {
      rowAtExecute = (await prisma.agentRun.findUnique({ where: { proposalRunId: runId } }))
        ?.status;
    };
    const outcome = await startProposalRun(deps, input);
    const runId = triageRunId(input.crmEventKey, 1);
    expect(outcome).toMatchObject({ propose: "started", runId });
    expect(rowAtExecute).toBe("pending");
    expect(executes()[0]?.body).toEqual({
      input: { contactId: String(contactId), mode: "propose" },
      async: true,
      run: { source: "deployment", version: 1 },
    });
    const [run] = await runsInDb();
    expect(run).toMatchObject({
      status: "running",
      workflowVersion: 1,
      mode: "propose",
      proposalRunId: runId,
      crmEventId: input.crmEventId,
    });
    expect(run?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sim.runs.get(runId)?.status).toBe("queued");
  });

  it("queue retry after a lost answer: Sim answers 409 and there is never a second run", async () => {
    sim.hooks.afterExecute = () => {
      throw new TypeError("fetch failed");
    };
    await expect(startProposalRun(deps, input)).rejects.toBeInstanceOf(SimOutcomeUnknownError);
    expect((await runsInDb())[0]?.status).toBe("unknown");

    sim.hooks.afterExecute = undefined;
    expect(await startProposalRun(deps, input)).toMatchObject({ propose: "already_started" });
    expect(executes()).toHaveLength(2);
    expect(sim.runs.size).toBe(1);
    expect(await runsInDb()).toHaveLength(1);
    expect((await runsInDb())[0]?.status).toBe("running");
  });

  it("the second execute is refused with 409 RUN_ID_CONFLICT", async () => {
    await startProposalRun(deps, input);
    const [run] = await runsInDb();
    const second = deps.sim.execute("wf-triage", {
      runId: run?.proposalRunId,
      version: 1,
    });
    await expect(second).rejects.toSatisfy(
      (error) => error instanceof SimApiError && error.status === 409 && error.isRunIdConflict,
    );
  });

  it("replay of the same event, even after the version moved on, starts nothing", async () => {
    await startProposalRun(deps, input);
    const replay = await startProposalRun({ ...deps, version: 2 }, input);
    expect(replay).toMatchObject({
      propose: "already_started",
      runId: triageRunId(input.crmEventKey, 1),
    });
    expect(executes()).toHaveLength(1);
    expect(await runsInDb()).toHaveLength(1);
  });

  it("keeps a refused run retryable and stores Sim's error", async () => {
    const failing: ProposeDeps = {
      ...deps,
      sim: {
        execute: () => {
          throw new SimApiError({
            method: "POST",
            path: "/x",
            status: 429,
            code: "RATE_LIMITED",
            message: "slow down",
            detailCode: null,
            details: null,
            requestId: null,
            body: null,
          });
        },
      },
    };
    await expect(startProposalRun(failing, input)).rejects.toBeInstanceOf(SimApiError);
    const [run] = await runsInDb();
    expect(run).toMatchObject({ status: "pending", error: { status: 429 } });
    expect(await startProposalRun(deps, input)).toMatchObject({ propose: "started" });
    expect((await runsInDb())[0]?.error).toBeNull();
  });

  it("never sends another portal's contact to Sim, or a purged lead", async () => {
    expect(await startProposalRun({ ...deps, portalId: 1n }, input)).toEqual({
      propose: "skipped",
      reason: "other_portal",
    });
    await prisma.lead.update({
      where: { id: input.leadId },
      data: { email: null, message: null, piiPurgedAt: new Date() },
    });
    expect(await startProposalRun(deps, input)).toEqual({
      propose: "skipped",
      reason: "lead_purged",
    });
    expect(sim.requests).toHaveLength(0);
    expect(await runsInDb()).toHaveLength(0);
  });
});

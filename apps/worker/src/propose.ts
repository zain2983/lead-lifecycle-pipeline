import { createHash } from "node:crypto";
import { SimApiError, type SimClient, SimOutcomeUnknownError } from "@repo/agent-runtime";
import { ensureProposalRun, type TransactionLimits } from "@repo/agent-runtime/store";
import { type AgentRun, Prisma, type PrismaClient } from "@repo/db";

/**
 * Start the `propose` run for a triaged lead (PLAN Phase 5, step 4). The `AgentRun` is written first, then
 * Sim is called with `X-Run-Id: triage_<sha256(crmEventKey|version)>` and answers at once: the job never
 * waits for the run, let alone for the person who approves it.
 *
 * Safe under retry and replay: the same event finds the same row and run ID, and Sim refuses a claimed ID
 * with `409 RUN_ID_CONFLICT`, so there is never a second run.
 */

export interface ProposeDeps {
  prisma: PrismaClient;
  sim: Pick<SimClient, "execute">;
  workflowId: string;
  version: number;
  /** The portal Sim's HubSpot credential belongs to. */
  portalId: bigint;
  transaction?: TransactionLimits;
}

export type ProposeOutcome =
  /** Sim accepted the run. */
  | { propose: "started"; agentRunId: string; runId: string }
  /** The run already exists (a retry or a replay): nothing new was started. */
  | { propose: "already_started"; agentRunId: string; runId: string }
  | { propose: "skipped"; reason: "other_portal" | "lead_purged" };

export interface ProposeInput {
  leadId: string;
  portalId: bigint;
  contactId: bigint;
  crmEventId: bigint;
  /** The event's dedupe key. */
  crmEventKey: string;
}

export async function startProposalRun(
  deps: ProposeDeps,
  input: ProposeInput,
): Promise<ProposeOutcome> {
  const { prisma } = deps;
  if (input.portalId !== deps.portalId) return { propose: "skipped", reason: "other_portal" };

  const simInput = { contactId: input.contactId.toString(), mode: "propose" };
  const event = await prisma.crmEvent.findUnique({
    where: { id: input.crmEventId },
    select: { id: true },
  });
  const ensured = await ensureProposalRun(
    prisma,
    {
      leadId: input.leadId,
      crmEventId: event?.id ?? null,
      crmEventKey: input.crmEventKey,
      workflowId: deps.workflowId,
      version: deps.version,
      inputHash: createHash("sha256").update(JSON.stringify(simInput)).digest("hex"),
    },
    deps.transaction,
  );
  if (!ensured) return { propose: "skipped", reason: "lead_purged" };
  const { run } = ensured;
  const propose = await executeProposalRun(deps, run, simInput);
  return { propose, agentRunId: run.id, runId: run.proposalRunId };
}

/**
 * Ask Sim for a run whose row is written, and record the answer on it. Shared by every subject. Throws on
 * Sim's error or no answer, after recording it.
 */
export async function executeProposalRun(
  deps: Pick<ProposeDeps, "prisma" | "sim">,
  run: AgentRun,
  input: Record<string, unknown>,
): Promise<"started" | "already_started"> {
  const { prisma } = deps;
  // `pending` and `unknown` are the states where Sim may not have the run: ask again with the same ID.
  if (run.status !== "pending" && run.status !== "unknown") return "already_started";
  /** Never moves a run backwards: the approval notification may already have marked it paused. */
  const mark = (data: Prisma.AgentRunUpdateManyMutationInput) =>
    prisma.agentRun.updateMany({
      where: { id: run.id, status: { in: ["pending", "unknown"] } },
      data,
    });
  const running = { status: "running", startedAt: new Date(), error: Prisma.DbNull };
  try {
    await deps.sim.execute(run.workflowId, {
      runId: run.proposalRunId,
      version: run.workflowVersion,
      input,
    });
  } catch (error) {
    if (error instanceof SimApiError && error.isRunIdConflict) {
      await mark(running);
      return "already_started";
    }
    if (error instanceof SimOutcomeUnknownError) {
      // The run may or may not exist. The retry reuses the ID, so it can't start a second one.
      await mark({ status: "unknown", error: { outcome: "unknown", reason: error.reason } });
    } else if (error instanceof SimApiError) {
      await mark({
        error: {
          status: error.status,
          code: error.code,
          detailCode: error.detailCode,
          message: error.message,
        },
      });
    }
    throw error;
  }
  await mark(running);
  return "started";
}

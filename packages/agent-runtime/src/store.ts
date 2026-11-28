import { lockHubSpotContact } from "@repo/crm-hubspot";
import { type AgentRun, Prisma, type PrismaClient } from "@repo/db";
import { type ApprovalDiff, type TriageRunResult, triageRunId } from "./triage.ts";

/**
 * The `agent_run` and `approval` rows (PLAN Phase 5), shared by the web app and the local worker.
 *
 * Both tables quote the lead's text, so every write that stores such text takes the same per-contact lock as
 * `purgeLeadPii` and checks `lead.pii_purged_at` inside the transaction: a late answer from Sim can't put
 * purged text back.
 */

/** Prisma's interactive-transaction limits, for a caller far from the database. */
export type TransactionLimits = { timeout: number; maxWait: number };

/** Statuses a run can still leave on its own. `paused` waits for a person; the rest are final. */
export const OPEN_RUN_STATUSES = ["pending", "running", "unknown"] as const;
export const PURGE_APPROVER = "privacy-purge";
const PURGED_DIFF = { purged: true };

type Tx = Prisma.TransactionClient;
type LeadRef = {
  hubspotPortalId: bigint | null;
  hubspotContactId: bigint | null;
  piiPurgedAt: Date | null;
};

/** Run `work` under the contact's lock, telling it whether the lead has been purged. */
async function underContactLock<T>(
  prisma: PrismaClient,
  leadId: string,
  limits: TransactionLimits | undefined,
  work: (tx: Tx, lead: LeadRef) => Promise<T>,
): Promise<T> {
  const select = { hubspotPortalId: true, hubspotContactId: true, piiPurgedAt: true } as const;
  const before = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select });
  return prisma.$transaction(async (tx) => {
    if (before.hubspotPortalId !== null && before.hubspotContactId !== null) {
      await lockHubSpotContact(tx, before.hubspotPortalId, before.hubspotContactId);
    }
    return work(tx, await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select }));
  }, limits);
}

export interface ProposalRunInput {
  leadId: string;
  /** The webhook event behind the triage job, when its row exists. */
  crmEventId: bigint | null;
  /** The event's dedupe key: with the version, it names the run. */
  crmEventKey: string;
  workflowId: string;
  version: number;
  /** sha256 of the input sent to Sim. */
  inputHash: string;
}

/**
 * The `AgentRun` for one triage event, written **before** Sim is called so the approval notification always
 * finds it. A retry or a replay of the same event gets the same row, with the version and run ID it already
 * has, even if the configured version has moved on since: one event never starts two proposal runs.
 * Null when the lead has been purged.
 */
export async function ensureProposalRun(
  prisma: PrismaClient,
  input: ProposalRunInput,
  limits?: TransactionLimits,
): Promise<{ run: AgentRun; created: boolean } | null> {
  return underContactLock(prisma, input.leadId, limits, async (tx, lead) => {
    if (lead.piiPurgedAt) return null;
    const proposalRunId = triageRunId(input.crmEventKey, input.version);
    const existing = await tx.agentRun.findFirst({
      where: {
        OR: [
          { proposalRunId },
          ...(input.crmEventId === null
            ? []
            : [
                {
                  crmEventId: input.crmEventId,
                  workflowId: input.workflowId,
                  mode: "propose" as const,
                },
              ]),
        ],
      },
      orderBy: { createdAt: "asc" },
    });
    if (existing) return { run: existing, created: false };
    const run = await tx.agentRun.create({
      data: {
        leadId: input.leadId,
        crmEventId: input.crmEventId,
        workflowId: input.workflowId,
        workflowVersion: input.version,
        mode: "propose",
        proposalRunId,
        inputHash: input.inputHash,
        status: "pending",
      },
    });
    return { run, created: true };
  });
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

export type RecordApprovalOutcome =
  | { outcome: "created" | "exists"; approvalId: string }
  /** The lead was purged: the approval is stored already rejected, without the proposal. */
  | { outcome: "purged"; approvalId: string }
  | { outcome: "unknown_run" }
  /** The notification's workflow or contact isn't the one this run was started for. */
  | { outcome: "mismatch"; reason: string };

export interface PendingProposal {
  workflowId: string;
  proposalRunId: string;
  /** Sim's `contextId`, the Human block's pause point. */
  contextId: string;
  diff: ApprovalDiff;
}

/**
 * The pending `Approval` for a paused proposal run, from the Human block's notification or, if that was
 * lost, from the worker reading the paused run. Idempotent: one approval per run.
 */
export async function recordPendingApproval(
  prisma: PrismaClient,
  proposal: PendingProposal,
  limits?: TransactionLimits,
): Promise<RecordApprovalOutcome> {
  const run = await prisma.agentRun.findUnique({
    where: { proposalRunId: proposal.proposalRunId },
    select: { id: true, leadId: true, workflowId: true },
  });
  if (!run) return { outcome: "unknown_run" };
  if (run.workflowId !== proposal.workflowId) {
    return { outcome: "mismatch", reason: "another workflow" };
  }
  return underContactLock(prisma, run.leadId, limits, async (tx, lead) => {
    const contactId = lead.hubspotContactId?.toString() ?? null;
    if (proposal.diff.contactId !== contactId) {
      return { outcome: "mismatch", reason: "another contact" } as const;
    }
    const existing = await tx.approval.findUnique({
      where: { agentRunId: run.id },
      select: { id: true },
    });
    if (existing) return { outcome: "exists", approvalId: existing.id } as const;
    const purged = lead.piiPurgedAt !== null;
    const approval = await tx.approval.create({
      data: {
        agentRunId: run.id,
        simContextId: proposal.contextId,
        diff: json(purged ? PURGED_DIFF : proposal.diff),
        ...(purged
          ? { decision: "rejected", approver: PURGE_APPROVER, decidedAt: new Date() }
          : {}),
      },
      select: { id: true },
    });
    const { contactId: _, ...shown } = proposal.diff;
    await tx.agentRun.updateMany({
      where: { id: run.id, status: { in: [...OPEN_RUN_STATUSES] } },
      data: {
        status: "paused",
        ...(purged
          ? {}
          : {
              output: json(shown),
              proposedDisposition: proposal.diff.proposal.triage_disposition,
              confidence: proposal.diff.proposal.confidence,
            }),
      },
    });
    return { outcome: purged ? "purged" : "created", approvalId: approval.id } as const;
  });
}

export type DecideOutcome = "decided" | "already_decided" | "not_found";

/**
 * A person's decision. Writes only the `Approval` row; the local worker resumes Sim. The first decision wins:
 * the update applies only while `decision` is null, so two requests can't both succeed.
 */
export async function decideApproval(
  prisma: PrismaClient,
  approvalId: string,
  decision: { approved: boolean; approver: string; comment?: string },
): Promise<DecideOutcome> {
  const { count } = await prisma.approval.updateMany({
    where: { id: approvalId, decision: null },
    data: {
      decision: decision.approved ? "approved" : "rejected",
      approver: decision.approver,
      comment: decision.comment || null,
      decidedAt: new Date(),
    },
  });
  if (count === 1) return "decided";
  const exists = await prisma.approval.count({ where: { id: approvalId } });
  return exists ? "already_decided" : "not_found";
}

export interface FinishedRun {
  status: "completed" | "failed" | "cancelled";
  /** The Response block's body, when it parsed. */
  result?: TriageRunResult;
  /** Sim's error, or why the output couldn't be read. */
  error?: unknown;
  latencyMs?: number | null;
  costUsd?: number | null;
}

/**
 * Record how a run ended. A `written` result also sets the lead's approved disposition, which nothing else
 * does: a proposal never counts. A purged lead keeps the status and timings but no text.
 */
export async function finishAgentRun(
  prisma: PrismaClient,
  runId: string,
  finished: FinishedRun,
  limits?: TransactionLimits,
): Promise<void> {
  const run = await prisma.agentRun.findUniqueOrThrow({
    where: { id: runId },
    select: { leadId: true },
  });
  await underContactLock(prisma, run.leadId, limits, async (tx, lead) => {
    const purged = lead.piiPurgedAt !== null;
    const { result } = finished;
    let output: Prisma.InputJsonValue | undefined;
    if (result && !purged) {
      const { contactId: _, mode: __, ...rest } = result;
      output = json(rest);
    }
    await tx.agentRun.update({
      where: { id: runId },
      data: {
        status: finished.status,
        completedAt: new Date(),
        latencyMs: finished.latencyMs ?? null,
        costUsd: finished.costUsd ?? null,
        ...(output === undefined ? {} : { output }),
        ...(result?.proposal && !purged
          ? {
              proposedDisposition: result.proposal.triage_disposition,
              confidence: result.proposal.confidence,
            }
          : {}),
        error: finished.error === undefined || purged ? Prisma.DbNull : json(finished.error),
      },
    });
    if (result?.outcome === "written" && result.proposal) {
      await tx.lead.update({
        where: { id: run.leadId },
        data: {
          triageDisposition: result.proposal.triage_disposition,
          dispositionAt: new Date(),
        },
      });
    }
  });
}

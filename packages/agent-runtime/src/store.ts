import { lockHubSpotContact } from "@repo/crm-hubspot";
import {
  type AgentRun,
  type AgentSubject,
  Prisma,
  type PrismaClient,
  type TicketSubject,
} from "@repo/db";
import type { TicketApprovalDiff, TicketRunResult } from "./ticket.ts";
import { type ApprovalDiff, type TriageRunResult, triageRunId } from "./triage.ts";

/**
 * The `agent_run` and `approval` rows (PLAN Phase 5), shared by the web app, the local worker and the fake
 * helpdesk. A run, and so its approval, belongs to one subject: a lead or a ticket (ADR 0019).
 *
 * Both tables quote the subject's text, so every write that stores such text takes the same lock as that
 * subject's purge (per contact for a lead, per ticket for a ticket) and checks `pii_purged_at` inside the
 * transaction: a late answer from Sim can't put purged text back.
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

/** `pg_advisory_xact_lock` on one ticket, by the intake's key: it holds before the row exists. */
async function lockTicket(tx: Tx, externalId: string) {
  const name = `ticket:${externalId}`;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${name}, 0))`;
}

async function underTicketLock<T>(
  prisma: PrismaClient,
  ticketId: string,
  limits: TransactionLimits | undefined,
  work: (tx: Tx, ticket: TicketSubject) => Promise<T>,
): Promise<T> {
  const where = { id: ticketId };
  const { externalId } = await prisma.ticketSubject.findUniqueOrThrow({ where });
  return prisma.$transaction(async (tx) => {
    await lockTicket(tx, externalId);
    return work(tx, await tx.ticketSubject.findUniqueOrThrow({ where }));
  }, limits);
}

interface Subject {
  type: AgentSubject;
  /** The subject's ID as the workflow knows it: a contact ID, or the helpdesk's ticket ID. */
  ref: string | null;
  purged: boolean;
}

/** Run `work` under the lock of whatever the run is about. */
async function underSubjectLock<T>(
  prisma: PrismaClient,
  run: { leadId: string | null; ticketId: string | null },
  limits: TransactionLimits | undefined,
  work: (tx: Tx, subject: Subject) => Promise<T>,
): Promise<T> {
  // The `agent_run_one_subject` CHECK: exactly one of the two links is set.
  if (run.leadId !== null) {
    return underContactLock(prisma, run.leadId, limits, (tx, lead) =>
      work(tx, {
        type: "lead",
        ref: lead.hubspotContactId?.toString() ?? null,
        purged: lead.piiPurgedAt !== null,
      }),
    );
  }
  if (run.ticketId === null) throw new Error("an agent run without a subject");
  return underTicketLock(prisma, run.ticketId, limits, (tx, ticket) =>
    work(tx, { type: "ticket", ref: ticket.ref, purged: ticket.piiPurgedAt !== null }),
  );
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

export interface TicketRunInput {
  /** The intake's idempotency key: with the version, it names the run. */
  externalId: string;
  /** The helpdesk's ticket ID. */
  ref: string;
  workflowId: string;
  version: number;
  /** sha256 of the ticket as it came in. */
  inputHash: string;
}

/**
 * The ticket's subject row and its one `propose` run, written **before** Sim is called, as for a lead. The same
 * ticket sent again gets the same run, whatever version is configured by then. Null when it has been purged.
 */
export async function ensureTicketRun(
  prisma: PrismaClient,
  input: TicketRunInput,
  limits?: TransactionLimits,
): Promise<{ run: AgentRun; ticket: TicketSubject; created: boolean } | null> {
  const { externalId, ref, workflowId } = input;
  return prisma.$transaction(async (tx) => {
    await lockTicket(tx, externalId);
    const ticket = await tx.ticketSubject.upsert({
      where: { externalId },
      create: { externalId, ref },
      update: {},
    });
    if (ticket.piiPurgedAt) return null;
    const existing = await tx.agentRun.findFirst({
      where: { ticketId: ticket.id, workflowId, mode: "propose" },
      orderBy: { createdAt: "asc" },
    });
    if (existing) return { run: existing, ticket, created: false };
    const run = await tx.agentRun.create({
      data: {
        subjectType: "ticket",
        ticketId: ticket.id,
        workflowId,
        workflowVersion: input.version,
        mode: "propose",
        proposalRunId: triageRunId(`ticket:${externalId}`, input.version),
        inputHash: input.inputHash,
        status: "pending",
      },
    });
    return { run, ticket, created: true };
  }, limits);
}

/**
 * Remove a ticket's text from this database: its runs' output and errors and its approvals' diff and comment,
 * as `purgeLeadPii` does for a lead. The rows, their IDs, statuses and timings stay. An approval nobody has
 * resumed becomes a rejection, so nothing is written for a purged ticket and Sim's run still ends. Not covered,
 * because they aren't in this database: the helpdesk's own ticket, and Sim's logs and paused-run snapshots.
 * Null when there is no such ticket.
 */
export async function purgeTicketPii(
  tx: Prisma.TransactionClient,
  ticketId: string,
): Promise<{ ticketId: string; alreadyPurged: boolean } | null> {
  const found = await tx.ticketSubject.findUnique({ where: { id: ticketId } });
  if (!found) return null;
  await lockTicket(tx, found.externalId);
  await tx.$executeRaw`
    UPDATE agent_run SET output = NULL, error = NULL, updated_at = now()
    WHERE ticket_id = ${ticketId}::uuid AND (output IS NOT NULL OR error IS NOT NULL)`;
  await tx.$executeRaw`
    UPDATE approval SET decision = 'rejected', approver = ${PURGE_APPROVER}, decided_at = now(),
      updated_at = now()
    WHERE resumed_at IS NULL AND approver IS DISTINCT FROM ${PURGE_APPROVER}
      AND agent_run_id IN (SELECT id FROM agent_run WHERE ticket_id = ${ticketId}::uuid)`;
  await tx.$executeRaw`
    UPDATE approval SET diff = '{"purged": true}'::jsonb, comment = NULL, updated_at = now()
    WHERE agent_run_id IN (SELECT id FROM agent_run WHERE ticket_id = ${ticketId}::uuid)`;
  const { count } = await tx.ticketSubject.updateMany({
    where: { id: ticketId, piiPurgedAt: null },
    data: { piiPurgedAt: new Date() },
  });
  return { ticketId, alreadyPurged: count === 0 };
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

export type RecordApprovalOutcome =
  | { outcome: "created" | "exists"; approvalId: string }
  /** The subject was purged: the approval is stored already rejected, without the proposal. */
  | { outcome: "purged"; approvalId: string }
  | { outcome: "unknown_run" }
  /** The notification's workflow or subject isn't the one this run was started for. */
  | { outcome: "mismatch"; reason: string };

export interface PendingProposal {
  workflowId: string;
  proposalRunId: string;
  /** Sim's `contextId`, the Human block's pause point. */
  contextId: string;
  /** A lead's diff names its contact, a ticket's its ticket: it must be the run's own subject. */
  diff: ApprovalDiff | TicketApprovalDiff;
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
    select: { id: true, leadId: true, ticketId: true, workflowId: true },
  });
  if (!run) return { outcome: "unknown_run" };
  if (run.workflowId !== proposal.workflowId) {
    return { outcome: "mismatch", reason: "another workflow" };
  }
  return underSubjectLock(prisma, run, limits, async (tx, subject) => {
    const { diff } = proposal;
    const lead = "contactId" in diff ? (diff as ApprovalDiff) : null;
    const ticket = lead ? null : (diff as TicketApprovalDiff);
    if (subject.type === "lead" && (!lead || lead.contactId !== subject.ref)) {
      return { outcome: "mismatch", reason: "another contact" } as const;
    }
    if (subject.type === "ticket" && (!ticket || ticket.ticketId !== subject.ref)) {
      return { outcome: "mismatch", reason: "another ticket" } as const;
    }
    const existing = await tx.approval.findUnique({
      where: { agentRunId: run.id },
      select: { id: true },
    });
    if (existing) return { outcome: "exists", approvalId: existing.id } as const;
    // A notification that arrives after the run ended (a late retry) would list a proposal nobody can act on.
    const now = await tx.agentRun.findUniqueOrThrow({
      where: { id: run.id },
      select: { status: true },
    });
    if (!(OPEN_RUN_STATUSES as readonly string[]).includes(now.status) && now.status !== "paused") {
      return { outcome: "mismatch", reason: "the run has ended" } as const;
    }
    const { purged } = subject;
    const approval = await tx.approval.create({
      data: {
        agentRunId: run.id,
        simContextId: proposal.contextId,
        diff: json(purged ? PURGED_DIFF : diff),
        ...(purged
          ? { decision: "rejected", approver: PURGE_APPROVER, decidedAt: new Date() }
          : {}),
      },
      select: { id: true },
    });
    // The run's output is the diff without the subject's ID.
    const { contactId: _, ticketId: __, ...shown } = diff as Record<string, unknown>;
    await tx.agentRun.updateMany({
      where: { id: run.id, status: { in: [...OPEN_RUN_STATUSES] } },
      data: {
        status: "paused",
        ...(purged
          ? {}
          : {
              output: json(shown),
              confidence: diff.proposal.confidence,
              ...(lead ? { proposedDisposition: lead.proposal.triage_disposition } : {}),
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
  result?: TriageRunResult | TicketRunResult;
  /** Sim's error, or why the output couldn't be read. */
  error?: unknown;
  latencyMs?: number | null;
  costUsd?: number | null;
}

/** Why a `written` result didn't set the lead's disposition. */
export type DispositionRefusal = "no_approval" | "not_approved" | "differs_from_approved";

/**
 * Record how a run ended. A lead's `written` result also sets its approved disposition, which nothing else
 * does: a proposal never counts. Sim's output is data, so the value is set only when this run's `Approval`
 * row says a person approved exactly that disposition; otherwise it is left alone and the reason returned.
 * A ticket's written values are the helpdesk's to hold. A purged subject keeps the status and timings but no
 * text.
 */
export async function finishAgentRun(
  prisma: PrismaClient,
  runId: string,
  finished: FinishedRun,
  limits?: TransactionLimits,
): Promise<{ dispositionRefused?: DispositionRefusal }> {
  const run = await prisma.agentRun.findUniqueOrThrow({
    where: { id: runId },
    select: { leadId: true, ticketId: true },
  });
  return underSubjectLock(prisma, run, limits, async (tx, { purged }) => {
    const { result } = finished;
    let output: Prisma.InputJsonValue | undefined;
    if (result && !purged) {
      const { contactId: _, ticketId: __, mode: ___, ...rest } = result as Record<string, unknown>;
      output = json(rest);
    }
    const proposal = purged ? null : result?.proposal;
    await tx.agentRun.update({
      where: { id: runId },
      data: {
        status: finished.status,
        completedAt: new Date(),
        latencyMs: finished.latencyMs ?? null,
        costUsd: finished.costUsd ?? null,
        ...(output === undefined ? {} : { output }),
        ...(proposal
          ? {
              confidence: proposal.confidence,
              ...("triage_disposition" in proposal
                ? { proposedDisposition: proposal.triage_disposition }
                : {}),
            }
          : {}),
        error: finished.error === undefined || purged ? Prisma.DbNull : json(finished.error),
      },
    });
    const written = result?.outcome === "written" ? result.proposal : null;
    if (run.leadId !== null && written && "triage_disposition" in written && !purged) {
      const approval = await tx.approval.findUnique({
        where: { agentRunId: runId },
        select: { decision: true, diff: true },
      });
      const shown = (approval?.diff as { proposal?: { triage_disposition?: unknown } } | null)
        ?.proposal?.triage_disposition;
      const refused: DispositionRefusal | null = !approval
        ? "no_approval"
        : approval.decision !== "approved"
          ? "not_approved"
          : shown !== written.triage_disposition
            ? "differs_from_approved"
            : null;
      if (refused) return { dispositionRefused: refused };
      await tx.lead.update({
        where: { id: run.leadId },
        data: { triageDisposition: written.triage_disposition, dispositionAt: new Date() },
      });
    }
    return {};
  });
}

import {
  type PausePoint,
  type RunStatus,
  SimApiError,
  type SimClient,
  SimOutcomeUnknownError,
  ticketProposalSchema,
  ticketRunResultSchema,
  triageProposalSchema,
  triageRunResultSchema,
} from "@repo/agent-runtime";
import {
  finishAgentRun,
  OPEN_RUN_STATUSES,
  type PendingProposal,
  recordPendingApproval,
  type TransactionLimits,
} from "@repo/agent-runtime/store";
import { errorText } from "@repo/core";
import type { AgentSubject, Prisma, PrismaClient } from "@repo/db";

/**
 * The local worker's side of an approval (PLAN Phase 5, step 5), for every subject (leads and tickets, ADR
 * 0019). Vercel can't reach the Mac, so the console only writes the decision; this loop resumes Sim with it, and follows every run to its end:
 *
 * 1. **Open runs** (started, not yet paused or finished): read them from Sim. A paused one with no `Approval`
 *    row gets one here, because Sim carries on when its notification fails.
 * 2. **Decided approvals**: resume the pause point, once, and store the run ID Sim returns.
 * 3. **Resumed runs**: record how they ended (a lead's `written` sets its disposition).
 *
 * Every step reads before it writes, so running a pass twice changes nothing. A call with no answer is left
 * for the next pass, which first asks Sim what happened.
 *
 * A run that paused existed in Sim. If Sim later answers 404 for it (its data was reset, or another Sim
 * answered), the run is closed as failed after {@link LOST_RUN_AFTER_MS}, saying so. Without that, every
 * pass would ask again forever, and enough such rows would fill each batch ahead of newer decisions.
 */

export interface SyncDeps {
  prisma: PrismaClient;
  sim: Pick<SimClient, "getRun" | "resume">;
  transaction?: TransactionLimits;
  log: (event: Record<string, unknown>) => void;
  /** Rows looked at per step and pass. */
  batch?: number;
  /** Look at these runs only (the fake helpdesk: its tickets). Absent: every run. */
  only?: Prisma.AgentRunWhereInput;
  /** How long Sim may lack a run after the decision (or the resume) before it's closed. */
  lostRunAfterMs?: number;
  now?: () => Date;
}

/** Long enough for any delay between Sim's answer and its run being readable; short enough not to pile up. */
export const LOST_RUN_AFTER_MS = 15 * 60 * 1000;
export const LOST_RUN_ERROR = "Sim no longer has this run, so it can't be resumed or followed";

/** True once `since` is further back than the grace period. */
function lostFor(deps: SyncDeps, since: Date | null): boolean {
  if (!since) return false;
  const now = (deps.now ?? (() => new Date()))().getTime();
  return now - since.getTime() >= (deps.lostRunAfterMs ?? LOST_RUN_AFTER_MS);
}

/** Close a run Sim has lost as failed. Nothing was resumed, so an approval keeps `resumedAt` null. */
async function closeLostRun(
  deps: SyncDeps,
  run: { id: string; proposalRunId: string },
  note: Record<string, unknown>,
): Promise<void> {
  await finishAgentRun(
    deps.prisma,
    run.id,
    { status: "failed", error: { message: LOST_RUN_ERROR } },
    deps.transaction,
  );
  deps.log({
    msg: "Sim no longer has the run: closed as failed",
    runId: run.proposalRunId,
    ...note,
  });
}

const FINAL = ["completed", "failed", "cancelled"] as const;
type Final = (typeof FINAL)[number];
const isFinal = (status: string): status is Final => (FINAL as readonly string[]).includes(status);

/** Sim's answer, or null when it doesn't have the run (queued a moment ago, or never started). */
async function readRun(
  deps: SyncDeps,
  workflowId: string,
  runId: string,
): Promise<RunStatus | null> {
  try {
    return await deps.sim.getRun(workflowId, runId, { includeOutput: true });
  } catch (error) {
    if (error instanceof SimApiError && error.status === 404) return null;
    throw error;
  }
}

/** What differs between the subjects: the contract of each one's workflow. */
const CONTRACTS = {
  lead: { proposal: triageProposalSchema, result: triageRunResultSchema, refKey: "contactId" },
  ticket: { proposal: ticketProposalSchema, result: ticketRunResultSchema, refKey: "ticketId" },
} as const satisfies Record<AgentSubject, unknown>;

/** The body of the workflow's Response block, wherever the run status puts it. */
export function readRunResult(output: unknown, subject: AgentSubject = "lead") {
  const body = (output as { data?: unknown } | null | undefined)?.data ?? output;
  return CONTRACTS[subject].result.safeParse(body);
}

async function finish(
  deps: SyncDeps,
  run: { id: string; subjectType: AgentSubject },
  status: RunStatus,
): Promise<{ status: string; outcome?: string }> {
  const final = status.status as Final;
  const parsed = final === "completed" ? readRunResult(status.output, run.subjectType) : null;
  const { dispositionRefused } = await finishAgentRun(
    deps.prisma,
    run.id,
    {
      status: final,
      latencyMs: status.durationMs,
      costUsd: status.cost?.total ?? null,
      ...(parsed?.success ? { result: parsed.data } : {}),
      ...(parsed && !parsed.success
        ? { error: { message: "the run's output isn't a triage result" } }
        : {}),
      ...(status.error ? { error: status.error } : {}),
    },
    deps.transaction,
  );
  if (dispositionRefused) {
    deps.log({ msg: "disposition not set", runId: run.id, reason: dispositionRefused });
  }
  return { status: final, outcome: parsed?.success ? parsed.data.outcome : undefined };
}

/**
 * The proposal as the pause point displays it (the Human block's Display Data): the fallback for a lost
 * notification. Display Data is a list of `{name, value}` fields.
 */
export function proposalFromPausePoint(point: PausePoint): {
  changes: unknown;
  proposal: unknown;
} | null {
  const fields = new Map<string, unknown>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return void value.forEach(walk);
    if (value === null || typeof value !== "object") return;
    const field = value as { name?: unknown; value?: unknown };
    if (typeof field.name === "string" && "value" in field) fields.set(field.name, field.value);
    else Object.values(value).forEach(walk);
  };
  walk(point.display);
  const parse = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  if (!fields.has("proposal") || !fields.has("changes")) return null;
  return { proposal: parse(fields.get("proposal")), changes: parse(fields.get("changes")) };
}

async function followOpenRuns(deps: SyncDeps): Promise<void> {
  const runs = await deps.prisma.agentRun.findMany({
    where: {
      ...(deps.only ? { AND: [deps.only] } : {}),
      mode: "propose",
      OR: [
        { status: { in: [...OPEN_RUN_STATUSES] } },
        // Paused with nobody to decide: the row was marked paused but the approval is missing.
        { status: "paused", approval: null },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: deps.batch ?? 25,
    include: {
      lead: { select: { hubspotContactId: true } },
      ticket: { select: { ref: true } },
    },
  });
  for (const run of runs) {
    try {
      const status = await readRun(deps, run.workflowId, run.proposalRunId);
      if (!status) continue;
      if (isFinal(status.status)) {
        const done = await finish(deps, run, status);
        deps.log({ msg: "agent run finished", runId: run.proposalRunId, ...done });
        continue;
      }
      if (status.status !== "paused") continue;
      const point = status.paused?.points.find((p) => p.kind === "human" && p.status === "paused");
      if (!point) continue;
      const shown = proposalFromPausePoint(point);
      const contract = CONTRACTS[run.subjectType];
      const proposal = contract.proposal.safeParse(shown?.proposal);
      if (!shown || !proposal.success || !Array.isArray(shown.changes)) {
        deps.log({ msg: "paused run without a readable proposal", runId: run.proposalRunId });
        continue;
      }
      const recorded = await recordPendingApproval(
        deps.prisma,
        {
          workflowId: run.workflowId,
          proposalRunId: run.proposalRunId,
          contextId: point.contextId,
          diff: {
            [contract.refKey]: run.ticket?.ref ?? run.lead?.hubspotContactId?.toString() ?? null,
            proposal: proposal.data,
            // The workflow pauses only when every check passed.
            checks: [],
            changes: shown.changes,
          } as unknown as PendingProposal["diff"],
        },
        deps.transaction,
      );
      deps.log({
        msg: "approval recorded from the paused run",
        runId: run.proposalRunId,
        ...recorded,
      });
    } catch (error) {
      deps.log({ msg: "run check failed", runId: run.proposalRunId, error: errorText(error) });
    }
  }
}

async function resumeDecided(deps: SyncDeps): Promise<void> {
  const approvals = await deps.prisma.approval.findMany({
    where: {
      decision: { not: null },
      resumedAt: null,
      // A run already closed (finished, or lost by Sim) has nothing left to resume.
      agentRun: deps.only ? { AND: [deps.only, { status: "paused" }] } : { status: "paused" },
    },
    orderBy: { decidedAt: "asc" },
    take: deps.batch ?? 25,
    include: { agentRun: true },
  });
  for (const approval of approvals) {
    const run = approval.agentRun;
    const ids = { approvalId: approval.id, runId: run.proposalRunId };
    const resumed = async (resumeRunId: string | null, note: Record<string, unknown>) => {
      await deps.prisma.$transaction([
        deps.prisma.approval.updateMany({
          where: { id: approval.id, resumedAt: null },
          data: { resumedAt: new Date() },
        }),
        ...(resumeRunId
          ? [deps.prisma.agentRun.update({ where: { id: run.id }, data: { resumeRunId } })]
          : []),
      ]);
      deps.log({ msg: "approval resumed", ...ids, resumeRunId, ...note });
    };
    try {
      const status = await readRun(deps, run.workflowId, run.proposalRunId);
      if (!status) {
        if (lostFor(deps, approval.decidedAt)) await closeLostRun(deps, run, ids);
        else deps.log({ msg: "decided approval: Sim doesn't have the run", ...ids });
        continue;
      }
      const waiting = (s: RunStatus) =>
        s.status === "paused" &&
        s.paused?.points.some(
          (p) => p.contextId === approval.simContextId && p.status === "paused",
        ) === true;
      if (!waiting(status)) {
        // Finished: someone or an earlier pass already decided it. Otherwise the pause isn't ready yet.
        if (isFinal(status.status)) await resumed(null, { alreadyDecided: status.status });
        continue;
      }
      try {
        const answer = await deps.sim.resume(run.workflowId, run.proposalRunId, {
          contextId: approval.simContextId,
          input: { approved: approval.decision === "approved", comment: approval.comment ?? "" },
        });
        await resumed(answer.runId, { decision: approval.decision });
      } catch (error) {
        if (!(error instanceof SimApiError && error.status === 409)) throw error;
        // Any 409 means this pause point can't be resumed now. Only a run that moved on was decided.
        const after = await readRun(deps, run.workflowId, run.proposalRunId);
        if (after && !waiting(after)) await resumed(null, { alreadyDecided: after.status });
        else deps.log({ msg: "resume refused (409): will look again", ...ids });
      }
    } catch (error) {
      deps.log({
        msg:
          error instanceof SimOutcomeUnknownError
            ? "resume outcome unknown: will look again"
            : "resume failed",
        ...ids,
        error: errorText(error),
      });
    }
  }
}

async function followResumedRuns(deps: SyncDeps): Promise<void> {
  const runs = await deps.prisma.agentRun.findMany({
    where: {
      ...(deps.only ? { AND: [deps.only] } : {}),
      status: "paused",
      approval: { resumedAt: { not: null } },
    },
    orderBy: { updatedAt: "asc" },
    take: deps.batch ?? 25,
    include: { approval: { select: { id: true, resumedAt: true } } },
  });
  for (const run of runs) {
    const runId = run.resumeRunId ?? run.proposalRunId;
    try {
      const status = await readRun(deps, run.workflowId, runId);
      if (!status) {
        if (lostFor(deps, run.approval?.resumedAt ?? null)) {
          await closeLostRun(deps, run, { approvalId: run.approval?.id, resumeRunId: runId });
        }
        continue;
      }
      if (!isFinal(status.status)) continue;
      const done = await finish(deps, run, status);
      deps.log({
        msg: "agent run finished",
        runId: run.proposalRunId,
        resumeRunId: runId,
        ...done,
      });
    } catch (error) {
      deps.log({ msg: "run check failed", runId, error: errorText(error) });
    }
  }
}

/** One pass of the three steps. Never throws for one row's failure. */
export async function syncAgentRuns(deps: SyncDeps): Promise<void> {
  await followOpenRuns(deps);
  await resumeDecided(deps);
  await followResumedRuns(deps);
}

/** How often the worker looks for decisions. A person is on the other end: a few seconds is plenty. */
export const SYNC_INTERVAL_SECONDS = 5;

/** Passes one after another, until stopped. `stop` waits for the pass in progress. */
export function startAgentRunSync(
  deps: SyncDeps,
  intervalSeconds = SYNC_INTERVAL_SECONDS,
): { stop(): Promise<void> } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const pass = () => {
    current = syncAgentRuns(deps)
      .catch((error: unknown) =>
        deps.log({ msg: "agent run sync failed", error: errorText(error) }),
      )
      .then(() => {
        if (!stopped) timer = setTimeout(pass, intervalSeconds * 1000);
      });
  };
  pass();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}

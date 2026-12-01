import { createHash, timingSafeEqual } from "node:crypto";
import {
  parseResumeEndpoint,
  type SimClient,
  SimOutcomeUnknownError,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_TEAMS,
  ticketApprovalDiffSchema,
  ticketNotificationSchema,
} from "@repo/agent-runtime";
import {
  decideApproval,
  ensureTicketRun,
  recordPendingApproval,
  type TransactionLimits,
} from "@repo/agent-runtime/store";
import { errorText } from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { z } from "zod";
import { syncAgentRuns } from "../approvals.ts";
import { executeProposalRun } from "../propose.ts";

/**
 * A fake helpdesk for `sim/ticket-triage` (docs/adr/0019-ticket-triage.md): ticket intake, the reads and the one
 * conditional write the workflow makes, and the approval of a paused run. It stands in for a real ticket system,
 * because the test account's key has no ticket scope. The tickets themselves are held in memory and gone on
 * restart: it is a test double with the same safety rules, not a service. Runs and approvals are rows in this
 * project's database, the same as a lead's, so the console shows them and the worker's sync follows them.
 *
 * - Intake is idempotent on `externalId`, and the ticket and run IDs come from it, so a retry can't start a
 *   second run, before or after a restart.
 * - The write takes only the four triage properties, on an open ticket, at the version the caller read.
 * - The first decision on an approval wins, and a pause point is resumed once.
 */

export interface HelpdeskDeps {
  prisma: PrismaClient;
  sim: Pick<SimClient, "execute" | "getRun" | "resume">;
  transaction?: TransactionLimits;
  workflowId: string;
  version: number;
  /** Bearer token for intake, reads and writes. */
  token: string;
  /** What the Human block's notification sends in `x-sim-approval-secret`. */
  approvalSecret: string;
  passcode: string;
  log?: (event: Record<string, unknown>) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export interface Ticket {
  id: string;
  externalId: string;
  /** Raised by every write. A write names the version it read. */
  version: number;
  status: "open" | "closed";
  subject: string;
  body: string;
  department: string | null;
  requester: { name: string; email: string };
  possibleDuplicates: string[];
  priority: string | null;
  team: string | null;
  triage_category: string | null;
  triage_confidence: string | null;
  history: { property: string; from: string | null; to: string; at: string; version: number }[];
}

export type RunState = "started" | "already_started" | "unknown" | "failed";

/** Synthetic data only: reserved domains. */
const RESERVED = /@([a-z0-9-]+\.)*example\.(com|org|net)$/i;
const intakeSchema = z.strictObject({
  externalId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(4000),
  department: z.string().max(80).optional(),
  requester: z.strictObject({
    name: z.string().min(1).max(80),
    email: z.string().max(120).regex(RESERVED, "must be at a reserved example domain"),
  }),
  possibleDuplicates: z.array(z.string().max(500)).max(10).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  team: z.enum(TICKET_TEAMS).optional(),
});

const writeSchema = z.strictObject({
  expectedVersion: z.number().int().positive(),
  set: z
    .strictObject({
      triage_category: z.enum(TICKET_CATEGORIES).optional(),
      triage_confidence: z
        .string()
        .regex(/^(0(\.\d+)?|1(\.0+)?)$/)
        .optional(),
      team: z.enum(TICKET_TEAMS).optional(),
      priority: z.enum(TICKET_PRIORITIES).optional(),
    })
    .refine((set) => Object.keys(set).length > 0, "nothing to write"),
});

const decisionSchema = z.strictObject({
  decision: z.enum(["approve", "reject"]),
  passcode: z.string().min(1).max(200),
  approver: z.string().trim().min(1).max(80),
  comment: z.string().trim().max(1000).optional(),
});

const digest = (text: string) => createHash("sha256").update(text).digest();
const matches = (given: string | null, expected: string) =>
  given !== null && timingSafeEqual(digest(given), digest(expected));

const MAX_BODY = 64 * 1024;
const RESUME_TRIES = 20;

const reply = (status: number, body: unknown) => Response.json(body, { status });

export function createHelpdesk(deps: HelpdeskDeps) {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const { prisma, transaction } = deps;
  const tickets = new Map<string, Ticket>();
  const delivering = new Set<string>();
  /** This helpdesk's runs: tickets of its one workflow. */
  const mine = { subjectType: "ticket", workflowId: deps.workflowId } as const;

  async function intake(body: unknown): Promise<Response> {
    const parsed = intakeSchema.safeParse(body);
    if (!parsed.success) return reply(400, { error: z.prettifyError(parsed.error) });
    const input = parsed.data;
    const inputHash = digest(JSON.stringify(input)).toString("hex");
    // From the intake key, so a ticket sent again after a restart keeps its ID, and no other ticket gets it.
    const id = `T-${digest(input.externalId).toString("hex").slice(0, 12)}`;
    const ensured = await ensureTicketRun(
      prisma,
      {
        externalId: input.externalId,
        ref: id,
        workflowId: deps.workflowId,
        version: deps.version,
        inputHash,
      },
      transaction,
    );
    if (!ensured) return reply(410, { error: "this ticket's data was erased" });
    const { run } = ensured;
    let ticket = tickets.get(id);
    const created = !ticket;
    if (!ticket) {
      // After a restart the run may be waiting for approval: only the ticket it was started for may take its place.
      if (run.inputHash !== inputHash) {
        return reply(409, { error: "this externalId was used for a different ticket" });
      }
      ticket = {
        id,
        externalId: input.externalId,
        version: 1,
        status: "open",
        subject: input.subject,
        body: input.body,
        department: input.department ?? null,
        requester: input.requester,
        possibleDuplicates: input.possibleDuplicates ?? [],
        priority: input.priority ?? null,
        team: input.team ?? null,
        triage_category: null,
        triage_confidence: null,
        history: [],
      };
      tickets.set(id, ticket);
    }
    let state: RunState;
    try {
      state = await executeProposalRun({ prisma, sim: deps.sim }, run, {
        ticketId: id,
        mode: "propose",
      });
    } catch (error) {
      log({ msg: "run start problem", ticketId: id, error: errorText(error) });
      // No answer is not a failure: the same intake sent again reuses the run ID.
      state = error instanceof SimOutcomeUnknownError ? "unknown" : "failed";
    }
    log({ msg: "ticket intake", ticketId: id, created, run: state });
    return reply(created ? 201 : 200, {
      ticketId: id,
      run: { runId: run.proposalRunId, version: run.workflowVersion, state },
    });
  }

  function write(ticket: Ticket, body: unknown): Response {
    const parsed = writeSchema.safeParse(body);
    // A property the workflow may not write (status, requester) lands here too.
    if (!parsed.success) return reply(422, { error: z.prettifyError(parsed.error) });
    const { expectedVersion, set } = parsed.data;
    if (ticket.status !== "open") return reply(409, { error: "the ticket is closed" });
    if (ticket.version !== expectedVersion) {
      return reply(412, { error: "the ticket changed", version: ticket.version });
    }
    ticket.version++;
    for (const [property, to] of Object.entries(set) as [keyof typeof set, string][]) {
      ticket.history.push({
        property,
        from: ticket[property],
        to,
        at: now().toISOString(),
        version: ticket.version,
      });
      ticket[property] = to;
    }
    log({ msg: "ticket written", ticketId: ticket.id, version: ticket.version });
    return reply(200, ticket);
  }

  async function notified(body: unknown): Promise<Response> {
    const parsed = ticketNotificationSchema.safeParse(body);
    if (!parsed.success) return reply(400, { error: z.prettifyError(parsed.error) });
    const { resumeEndpoint, ticketId, proposal, checks, changes, outputCheck } = parsed.data;
    const resume = parseResumeEndpoint(resumeEndpoint);
    if (!resume || resume.workflowId !== deps.workflowId) {
      return reply(422, { error: "another workflow" });
    }
    // Only the run this ticket's intake started may ask for its approval.
    const recorded = await recordPendingApproval(
      prisma,
      {
        workflowId: resume.workflowId,
        proposalRunId: resume.runId,
        contextId: resume.contextId,
        diff: { ticketId, proposal, checks, changes, ...(outputCheck ? { outputCheck } : {}) },
      },
      transaction,
    );
    if (recorded.outcome === "unknown_run" || recorded.outcome === "mismatch") {
      return reply(422, { error: "not this ticket's run" });
    }
    log({ msg: "approval notification", ticketId, ...recorded });
    return reply(recorded.outcome === "created" ? 201 : 200, recorded);
  }

  const readApprovals = (where: Prisma.ApprovalWhereInput) =>
    prisma.approval.findMany({
      where: { ...where, agentRun: mine },
      include: { agentRun: { include: { ticket: { select: { ref: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

  /** An approval as `GET /approvals` shows it. The proposal is null once the ticket is purged. */
  function shown({ agentRun, ...row }: Awaited<ReturnType<typeof readApprovals>>[number]) {
    const diff = ticketApprovalDiffSchema.safeParse(row.diff);
    return {
      id: row.id,
      runId: agentRun.proposalRunId,
      ticketId: agentRun.ticket?.ref ?? null,
      contextId: row.simContextId,
      proposal: diff.success ? diff.data.proposal : null,
      changes: diff.success ? diff.data.changes : [],
      decision: row.decision && {
        approved: row.decision === "approved",
        approver: row.approver,
        comment: row.comment ?? "",
        at: row.decidedAt?.toISOString(),
      },
      resumeRunId: agentRun.resumeRunId,
      resumed: row.resumedAt !== null,
    };
  }

  /**
   * Resume the decided pause point now, with the worker's own steps, which read the run first and resume once.
   * One that Sim isn't ready for is picked up by the sync loop or by the same decision sent again.
   */
  async function deliver(approvalId: string, agentRunId: string): Promise<void> {
    if (delivering.has(approvalId)) return;
    delivering.add(approvalId);
    try {
      for (let i = 0; i < RESUME_TRIES; i++) {
        await syncAgentRuns({ prisma, sim: deps.sim, transaction, log, only: { id: agentRunId } });
        const now = await prisma.approval.findUnique({ where: { id: approvalId } });
        if (now?.resumedAt) return;
        await sleep(1000);
      }
    } catch (error) {
      log({ msg: "resume problem", approvalId, error: errorText(error) });
    } finally {
      delivering.delete(approvalId);
    }
  }

  async function decide(approvalId: string, body: unknown): Promise<Response> {
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) return reply(400, { result: "invalid" });
    const { decision, passcode, approver, comment } = parsed.data;
    if (!matches(passcode, deps.passcode)) return reply(401, { result: "wrong_passcode" });
    const isId = z.uuid().safeParse(approvalId).success;
    const [found] = isId ? await readApprovals({ id: approvalId }) : [];
    if (!found) return reply(404, { error: "not found" });
    const approved = decision === "approve";
    const first =
      (await decideApproval(prisma, approvalId, { approved, approver, comment })) === "decided";
    const [after] = await readApprovals({ id: approvalId });
    // The same decision sent again delivers one that Sim hasn't confirmed yet.
    if (after?.decision === (approved ? "approved" : "rejected")) {
      await deliver(approvalId, found.agentRunId);
    }
    const [last] = await readApprovals({ id: approvalId });
    log({ msg: "approval decision", approvalId, first, decision });
    return reply(first ? 200 : 409, {
      result: first ? "decided" : "already_decided",
      resumed: Boolean(last?.resumedAt),
      resumeRunId: last?.agentRun.resumeRunId ?? null,
    });
  }

  return {
    async handle(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url);
      const [, resource, id, action, ...rest] = pathname.split("/");
      if (rest.length) return reply(404, { error: "not found" });
      let body: unknown;
      if (request.method === "POST" || request.method === "PATCH") {
        const text = await request.text();
        if (text.length > MAX_BODY) return reply(413, { error: "too large" });
        try {
          body = JSON.parse(text);
        } catch {
          return reply(400, { error: "not JSON" });
        }
      }

      if (resource === "approvals" && request.method === "POST") {
        if (!id) {
          if (!matches(request.headers.get("x-sim-approval-secret"), deps.approvalSecret)) {
            return reply(401, { error: "unauthorized" });
          }
          return notified(body);
        }
        if (action !== "decision") return reply(404, { error: "not found" });
        return decide(id, body);
      }

      if (!matches(request.headers.get("authorization"), `Bearer ${deps.token}`)) {
        return reply(401, { error: "unauthorized" });
      }
      if (resource === "approvals" && request.method === "GET" && !id) {
        return reply(200, { approvals: (await readApprovals({})).map(shown) });
      }
      if (resource !== "tickets" || action) return reply(404, { error: "not found" });
      if (!id) {
        return request.method === "POST" ? intake(body) : reply(404, { error: "not found" });
      }
      const ticket = tickets.get(id);
      if (!ticket) return reply(404, { error: "not found" });
      if (request.method === "GET") return reply(200, ticket);
      if (request.method === "PATCH") return write(ticket, body);
      return reply(405, { error: "method not allowed" });
    },
    /** For tests: what a person editing the ticket in a real helpdesk would do. */
    edit(id: string, change: Partial<Pick<Ticket, "status" | "priority" | "team">>): void {
      const ticket = tickets.get(id);
      if (!ticket) throw new Error(`no ticket ${id}`);
      Object.assign(ticket, change, { version: ticket.version + 1 });
    },
  };
}

/**
 * A request's address as it is logged: no query string, and the ticket or approval ID in the second segment
 * replaced by `:id`, so a log line names the route and not the ticket.
 */
export function logPath(url: string | undefined): string {
  const { pathname } = new URL(url ?? "/", "http://helpdesk.local");
  return pathname
    .split("/")
    .map((segment, index) => (index === 2 ? ":id" : segment.slice(0, 40)))
    .join("/");
}

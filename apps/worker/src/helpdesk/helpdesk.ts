import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  parseResumeEndpoint,
  type RunStatus,
  SimApiError,
  type SimClient,
  SimOutcomeUnknownError,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_TEAMS,
  type TicketNotification,
  ticketNotificationSchema,
  triageRunId,
} from "@repo/agent-runtime";
import { errorText } from "@repo/core";
import { z } from "zod";

/**
 * A fake helpdesk for `sim/ticket-triage` (docs/adr/0019-ticket-triage.md): ticket intake, the reads and the one
 * conditional write the workflow makes, and the approval of a paused run. It stands in for a real ticket system,
 * because the test account's key has no ticket scope. Everything is held in memory and gone on restart: it is a
 * test double with the same safety rules, not a service.
 *
 * - Intake is idempotent on `externalId`, and the run ID comes from it, so a retry can't start a second run.
 * - The write takes only the four triage properties, on an open ticket, at the version the caller read.
 * - The first decision on an approval wins, and a pause point is resumed once.
 */

export interface HelpdeskDeps {
  sim: Pick<SimClient, "execute" | "getRun" | "resume">;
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

export interface TicketApproval {
  id: string;
  runId: string;
  ticketId: string;
  contextId: string;
  proposal: TicketNotification["proposal"];
  changes: TicketNotification["changes"];
  decision: { approved: boolean; approver: string; comment: string; at: string } | null;
  /** The run Sim started for the resume. Null until it answered. */
  resumeRunId: string | null;
  resumed: boolean;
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
  const tickets = new Map<string, Ticket>();
  const approvals = new Map<string, TicketApproval>();
  const delivering = new Set<string>();
  let next = 1001;

  const runIdOf = (ticket: Ticket) => triageRunId(`ticket:${ticket.externalId}`, deps.version);

  /** Starts the ticket's one `propose` run. Safe to repeat: Sim refuses a claimed run ID. */
  async function startRun(ticket: Ticket): Promise<RunState> {
    try {
      await deps.sim.execute(deps.workflowId, {
        runId: runIdOf(ticket),
        version: deps.version,
        input: { ticketId: ticket.id, mode: "propose" },
      });
      return "started";
    } catch (error) {
      if (error instanceof SimApiError && error.isRunIdConflict) return "already_started";
      log({ msg: "run start problem", ticketId: ticket.id, error: errorText(error) });
      // No answer is not a failure: the same intake sent again reuses the run ID.
      return error instanceof SimOutcomeUnknownError ? "unknown" : "failed";
    }
  }

  async function intake(body: unknown): Promise<Response> {
    const parsed = intakeSchema.safeParse(body);
    if (!parsed.success) return reply(400, { error: z.prettifyError(parsed.error) });
    const input = parsed.data;
    let ticket = [...tickets.values()].find((t) => t.externalId === input.externalId);
    const created = !ticket;
    if (!ticket) {
      ticket = {
        id: `T-${next++}`,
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
      tickets.set(ticket.id, ticket);
    }
    const state = await startRun(ticket);
    log({ msg: "ticket intake", ticketId: ticket.id, created, run: state });
    return reply(created ? 201 : 200, {
      ticketId: ticket.id,
      run: { runId: runIdOf(ticket), version: deps.version, state },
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

  function notified(body: unknown): Response {
    const parsed = ticketNotificationSchema.safeParse(body);
    if (!parsed.success) return reply(400, { error: z.prettifyError(parsed.error) });
    const resume = parseResumeEndpoint(parsed.data.resumeEndpoint);
    const ticket = tickets.get(parsed.data.ticketId);
    if (!resume || resume.workflowId !== deps.workflowId) {
      return reply(422, { error: "another workflow" });
    }
    // Only the run this ticket's intake started may ask for its approval.
    if (!ticket || resume.runId !== runIdOf(ticket)) {
      return reply(422, { error: "not this ticket's run" });
    }
    const existing = [...approvals.values()].find((a) => a.runId === resume.runId);
    if (existing) return reply(200, { approvalId: existing.id, outcome: "exists" });
    const approval: TicketApproval = {
      id: randomUUID(),
      runId: resume.runId,
      ticketId: ticket.id,
      contextId: resume.contextId,
      proposal: parsed.data.proposal,
      changes: parsed.data.changes,
      decision: null,
      resumeRunId: null,
      resumed: false,
    };
    approvals.set(approval.id, approval);
    log({ msg: "approval pending", approvalId: approval.id, ticketId: ticket.id });
    return reply(201, { approvalId: approval.id, outcome: "created" });
  }

  const waiting = (status: RunStatus, contextId: string) =>
    status.status === "paused" &&
    status.paused?.points.some((p) => p.contextId === contextId && p.status === "paused") === true;

  /** Resumes the pause point once, after reading that the run is waiting there. */
  async function deliver(approval: TicketApproval): Promise<void> {
    const { decision } = approval;
    if (!decision || approval.resumed || delivering.has(approval.id)) return;
    delivering.add(approval.id);
    try {
      for (let i = 0; i < RESUME_TRIES; i++) {
        const status = await deps.sim.getRun(deps.workflowId, approval.runId);
        if (["completed", "failed", "cancelled"].includes(status.status)) {
          approval.resumed = true;
          return;
        }
        if (waiting(status, approval.contextId)) {
          try {
            const answer = await deps.sim.resume(deps.workflowId, approval.runId, {
              contextId: approval.contextId,
              input: { approved: decision.approved, comment: decision.comment },
            });
            approval.resumeRunId = answer.runId;
            approval.resumed = true;
            return;
          } catch (error) {
            // A 409 means this pause can't be resumed now. Only a run that moved on was decided.
            if (!(error instanceof SimApiError && error.status === 409)) throw error;
          }
        }
        await sleep(1000);
      }
    } catch (error) {
      log({ msg: "resume problem", approvalId: approval.id, error: errorText(error) });
    } finally {
      delivering.delete(approval.id);
    }
  }

  async function decide(approval: TicketApproval, body: unknown): Promise<Response> {
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) return reply(400, { result: "invalid" });
    const { decision, passcode, approver, comment } = parsed.data;
    if (!matches(passcode, deps.passcode)) return reply(401, { result: "wrong_passcode" });
    const approved = decision === "approve";
    // Checked and set with no await in between: two requests can't both decide.
    const first = approval.decision === null;
    if (first) {
      approval.decision = { approved, approver, comment: comment ?? "", at: now().toISOString() };
    }
    // The same decision sent again delivers one that Sim hasn't confirmed yet.
    if (first || approval.decision?.approved === approved) await deliver(approval);
    log({ msg: "approval decision", approvalId: approval.id, first, decision });
    return reply(first ? 200 : 409, {
      result: first ? "decided" : "already_decided",
      resumed: approval.resumed,
      resumeRunId: approval.resumeRunId,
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
        const approval = approvals.get(id);
        if (!approval || action !== "decision") return reply(404, { error: "not found" });
        return decide(approval, body);
      }

      if (!matches(request.headers.get("authorization"), `Bearer ${deps.token}`)) {
        return reply(401, { error: "unauthorized" });
      }
      if (resource === "approvals" && request.method === "GET" && !id) {
        return reply(200, { approvals: [...approvals.values()] });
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

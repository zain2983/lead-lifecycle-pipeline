import { randomUUID } from "node:crypto";
import { SimApiError, SimOutcomeUnknownError, type TicketProposal } from "@repo/agent-runtime";
import { decideApproval, purgeTicketPii } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { syncAgentRuns } from "../src/approvals.ts";
import { createHelpdesk, type HelpdeskDeps } from "../src/helpdesk/helpdesk.ts";
import { eraseTicket, parseEraseArgs } from "../src/ops/erase.ts";
import { retention } from "../src/ops/retention.ts";

/** A stub Sim and the real, migrated Postgres. Nothing here reaches Sim or a model. */

let prisma: PrismaClient;
/** This suite's own workflow and intake keys: other suites share the database. */
const WORKFLOW = `wf-ticket-${randomUUID().slice(0, 8)}`;
let externalId: string;

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
beforeEach(() => {
  externalId = `ext-${randomUUID()}`;
});
afterAll(async () => {
  const mine = { workflowId: WORKFLOW };
  const runs = await prisma.agentRun.findMany({ where: mine, select: { ticketId: true } });
  await prisma.approval.deleteMany({ where: { agentRun: mine } });
  await prisma.agentRun.deleteMany({ where: mine });
  const ids = runs.flatMap((r) => (r.ticketId ? [r.ticketId] : []));
  await prisma.ticketSubject.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

const TOKEN = "t".repeat(32);
const SECRET = "s".repeat(32);
const PASSCODE = "p".repeat(20);

function setup(over: Partial<{ execute: "conflict" | "unknown" }> = {}) {
  /** What the paused run displays, for the lost-notification tests. */
  const display: { value: unknown } = { value: null };
  const calls = { execute: [] as string[], resume: [] as unknown[] };
  let paused = true;
  const finished: { value: unknown } = { value: undefined };
  const sim = {
    async execute(_workflowId: string, options: { runId?: string }) {
      const runId = options.runId as string;
      if (over.execute === "unknown") {
        throw new SimOutcomeUnknownError({
          method: "POST",
          path: "/execute",
          reason: "timeout",
          runId,
        });
      }
      if (calls.execute.includes(runId)) {
        throw new SimApiError({
          method: "POST",
          path: "/execute",
          status: 409,
          code: "CONFLICT",
          detailCode: "RUN_ID_CONFLICT",
          message: "claimed",
          details: null,
          requestId: null,
          body: null,
        });
      }
      calls.execute.push(runId);
      return {};
    },
    async getRun() {
      const point = { contextId: "ctx", status: "paused", kind: "human", display: display.value };
      return paused
        ? { status: "paused", paused: { points: [point] } }
        : { status: "completed", output: finished.value, durationMs: 900 };
    },
    async resume(_w: string, _r: string, options: unknown) {
      calls.resume.push(options);
      paused = false;
      // Unique per run: `agent_run.resume_run_id` is.
      return { runId: `resume-${_r}` };
    },
  } as unknown as HelpdeskDeps["sim"];
  const deps = {
    prisma,
    sim,
    workflowId: WORKFLOW,
    version: 1,
    token: TOKEN,
    approvalSecret: SECRET,
    passcode: PASSCODE,
    sleep: async () => {},
  };
  const desk = createHelpdesk(deps);
  const send = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` },
  ) => {
    const response = await desk.handle(
      new Request(`http://helpdesk.local${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever came back
    return { status: response.status, body: (await response.json()) as any };
  };
  /** One pass of the worker's own loop over this suite's runs. */
  const sync = () => syncAgentRuns({ prisma, sim, log: () => {}, only: { workflowId: WORKFLOW } });
  return { desk, send, calls, deps, sync, display, finished };
}

const intake = () => ({
  externalId,
  subject: "VPN",
  body: "The VPN drops.",
  requester: { name: "Pat Example", email: "pat@staff.example.com" },
});

const proposal: TicketProposal = {
  category: "network",
  impact: "single_user",
  work_blocked: true,
  priority: "medium",
  team: "network",
  extracted: [],
  suggested_reply: "",
  rationale: "VPN.",
  confidence: 0.9,
};

async function pending(context = setup()) {
  const created = await context.send("POST", "/tickets", intake());
  const { ticketId, run } = created.body;
  const notification = {
    resumeEndpoint: `http://sim/api/resume/${WORKFLOW}/${run.runId}/ctx`,
    ticketId,
    proposal,
    checks: [],
    changes: [{ property: "team", current: null, proposed: "network" }],
  };
  const notified = await context.send("POST", "/approvals", notification, {
    "x-sim-approval-secret": SECRET,
  });
  return { ...context, ticketId, notification, approvalId: notified.body.approvalId as string };
}

const decision = (value: "approve" | "reject", passcode = PASSCODE) => ({
  decision: value,
  passcode,
  approver: "test",
});

describe("fake helpdesk: intake", () => {
  it("starts one run per ticket, however often it is sent", async () => {
    const { send, calls } = setup();
    const first = await send("POST", "/tickets", intake());
    const again = await send("POST", "/tickets", intake());
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.ticketId).toBe(first.body.ticketId);
    expect(again.body.run).toMatchObject({
      runId: first.body.run.runId,
      state: "already_started",
    });
    expect(calls.execute).toHaveLength(1);
  });

  it("reports a start with no answer as unknown, not failed", async () => {
    const { send } = setup({ execute: "unknown" });
    expect((await send("POST", "/tickets", intake())).body.run.state).toBe("unknown");
  });

  it("refuses a real address, and a request without the token", async () => {
    const { send } = setup();
    const real = { ...intake(), requester: { name: "A", email: "a@company.test" } };
    expect((await send("POST", "/tickets", real)).status).toBe(400);
    expect((await send("POST", "/tickets", intake(), {})).status).toBe(401);
  });
});

describe("fake helpdesk: the write", () => {
  const patch = { expectedVersion: 1, set: { team: "network", priority: "medium" } };

  it("writes once at the version read; the same write again is refused", async () => {
    const { send } = setup();
    const { ticketId } = (await send("POST", "/tickets", intake())).body;
    const path = `/tickets/${ticketId}`;
    expect((await send("PATCH", path, patch)).status).toBe(200);
    expect((await send("PATCH", path, patch)).status).toBe(412);
    const ticket = (await send("GET", path)).body;
    expect(ticket.version).toBe(2);
    expect(ticket.history).toHaveLength(2);
  });

  it.each([[{ status: "closed" }], [{ requester: "someone" }], [{ team: "friends" }], [{}]])(
    "refuses to set %j",
    async (set) => {
      const { send } = setup();
      const { ticketId } = (await send("POST", "/tickets", intake())).body;
      const result = await send("PATCH", `/tickets/${ticketId}`, { expectedVersion: 1, set });
      expect(result.status).toBe(422);
    },
  );

  it("refuses a closed ticket, and one a person changed since the read", async () => {
    const { send, desk } = setup();
    const { ticketId } = (await send("POST", "/tickets", intake())).body;
    desk.edit(ticketId, { priority: "high" });
    expect((await send("PATCH", `/tickets/${ticketId}`, patch)).status).toBe(412);
    desk.edit(ticketId, { status: "closed" });
    const closed = await send("PATCH", `/tickets/${ticketId}`, { ...patch, expectedVersion: 3 });
    expect(closed.status).toBe(409);
  });
});

describe("fake helpdesk: approvals", () => {
  it("takes a notification once, with the secret, for the ticket's own run only", async () => {
    const { send, notification, approvalId } = await pending();
    const headers = { "x-sim-approval-secret": SECRET };
    const again = await send("POST", "/approvals", notification, headers);
    expect(again.body).toEqual({ approvalId, outcome: "exists" });
    expect((await send("POST", "/approvals", notification, {})).status).toBe(401);
    const other = {
      ...notification,
      resumeEndpoint: `http://sim/api/resume/${WORKFLOW}/triage_other/ctx`,
    };
    expect((await send("POST", "/approvals", other, headers)).status).toBe(422);
  });

  it("lets the first decision win and resumes once", async () => {
    const { send, calls, approvalId } = await pending();
    const path = `/approvals/${approvalId}/decision`;
    const post = (body: unknown) => send("POST", path, body, {});
    expect((await post(decision("approve", "wrong"))).status).toBe(401);
    expect(calls.resume).toHaveLength(0);
    expect((await post(decision("approve"))).body).toMatchObject({
      resumeRunId: expect.stringMatching(/^resume-triage_/),
    });
    expect((await post(decision("approve"))).status).toBe(409);
    expect((await post(decision("reject"))).status).toBe(409);
    expect(calls.resume).toEqual([{ contextId: "ctx", input: { approved: true, comment: "" } }]);
  });

  it("keeps approvals in the database: a restarted helpdesk lists and resumes them", async () => {
    const { deps, calls, approvalId, ticketId } = await pending();
    const restarted = createHelpdesk(deps);
    const list = await restarted.handle(
      new Request("http://helpdesk.local/approvals", {
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    );
    const { approvals } = (await list.json()) as { approvals: { id: string }[] };
    expect(approvals.find((a) => a.id === approvalId)).toMatchObject({
      ticketId,
      proposal,
      decision: null,
      resumed: false,
    });
    const answer = await restarted.handle(
      new Request(`http://helpdesk.local/approvals/${approvalId}/decision`, {
        method: "POST",
        body: JSON.stringify(decision("approve")),
      }),
    );
    expect(answer.status).toBe(200);
    expect(calls.resume).toHaveLength(1);
  });

  it("gives a ticket sent again after a restart its old IDs, and refuses another in its place", async () => {
    const { deps, ticketId, send } = await pending();
    const restarted = createHelpdesk(deps);
    const post = (body: unknown) =>
      restarted.handle(
        new Request("http://helpdesk.local/tickets", {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify(body),
        }),
      );
    expect((await post({ ...intake(), body: "Something else." })).status).toBe(409);
    const again = (await (await post(intake())).json()) as { ticketId: string };
    expect(again.ticketId).toBe(ticketId);
    expect((await send("GET", `/tickets/${ticketId}`)).status).toBe(200);
  });
});

describe("ticket approvals through the shared store, console decision and worker", () => {
  const stored = (ticketId: string) =>
    prisma.ticketSubject.findUniqueOrThrow({
      where: { ref: ticketId },
      include: { agentRuns: { include: { approval: true } } },
    });
  const only = async (ticketId: string) => {
    const [run] = (await stored(ticketId)).agentRuns;
    if (!run) throw new Error("no run");
    return run;
  };

  it("records the run as a ticket's, with no lead, and its proposal on the approval", async () => {
    const { ticketId } = await pending();
    const run = await only(ticketId);
    expect(run).toMatchObject({
      subjectType: "ticket",
      leadId: null,
      status: "paused",
      confidence: 0.9,
      proposedDisposition: null,
    });
    expect(run.approval?.diff).toMatchObject({ ticketId, proposal });
  });

  it("resumes a decision made outside the helpdesk, once, and records how the run ended", async () => {
    const { ticketId, approvalId, calls, sync, finished } = await pending();
    finished.value = {
      outcome: "written",
      mode: "propose",
      ticketId,
      proposal,
      checks: [],
      changes: [],
    };
    await decideApproval(prisma, approvalId, { approved: true, approver: "console admin" });
    await sync();
    await sync();
    expect(calls.resume).toEqual([{ contextId: "ctx", input: { approved: true, comment: "" } }]);
    expect(await only(ticketId)).toMatchObject({
      status: "completed",
      resumeRunId: expect.stringMatching(/^resume-triage_/),
      output: { outcome: "written" },
      latencyMs: 900,
    });
  });

  it("recovers a lost notification from the paused run", async () => {
    const { send, sync, display } = setup();
    const { ticketId } = (await send("POST", "/tickets", intake())).body;
    display.value = [
      { name: "proposal", value: proposal },
      { name: "changes", value: [{ property: "team", current: null, proposed: "network" }] },
    ];
    await sync();
    await sync();
    const run = await only(ticketId);
    expect(run.status).toBe("paused");
    expect(run.approval).toMatchObject({ simContextId: "ctx", decision: null });
    expect(run.approval?.diff).toMatchObject({ ticketId, proposal });
  });

  it("refuses a lead-shaped or another ticket's proposal for the run", async () => {
    const { send } = setup();
    const { run } = (await send("POST", "/tickets", intake())).body;
    const notification = {
      resumeEndpoint: `http://sim/api/resume/${WORKFLOW}/${run.runId}/ctx`,
      ticketId: "T-other",
      proposal,
      checks: [],
      changes: [],
    };
    const headers = { "x-sim-approval-secret": SECRET };
    expect((await send("POST", "/approvals", notification, headers)).status).toBe(422);
  });

  it("purges a ticket: the text goes, a waiting approval is rejected, nothing refills it", async () => {
    const { send, ticketId, notification, approvalId, calls, sync } = await pending();
    await decideApproval(prisma, approvalId, {
      approved: true,
      approver: "test",
      comment: "VPN note",
    });
    expect(await eraseTicket(prisma, ticketId, false)).toMatchObject({ applied: false });
    expect((await only(ticketId)).output).not.toBeNull();

    await eraseTicket(prisma, ticketId, true);
    const run = await only(ticketId);
    expect(run).toMatchObject({ output: null, error: null });
    expect(run.approval).toMatchObject({
      decision: "rejected",
      approver: "privacy-purge",
      diff: { purged: true },
      comment: null,
    });
    expect((await stored(ticketId)).piiPurgedAt).not.toBeNull();
    await sync();
    expect(calls.resume).toMatchObject([{ input: { approved: false } }]);
    // A late notification, a repeated intake and a second purge.
    const headers = { "x-sim-approval-secret": SECRET };
    await send("POST", "/approvals", notification, headers);
    expect((await only(ticketId)).output).toBeNull();
    expect((await send("POST", "/tickets", intake())).status).toBe(410);
    expect((await eraseTicket(prisma, ticketId, true)).alreadyPurged).toHaveLength(1);
  });

  it("stores a notification that arrives after the purge as rejected, without the proposal", async () => {
    const { send } = setup();
    const { ticketId, run } = (await send("POST", "/tickets", intake())).body;
    const { id } = await prisma.ticketSubject.findUniqueOrThrow({ where: { ref: ticketId } });
    await prisma.$transaction((tx) => purgeTicketPii(tx, id));
    const answer = await send(
      "POST",
      "/approvals",
      {
        resumeEndpoint: `http://sim/api/resume/${WORKFLOW}/${run.runId}/ctx`,
        ticketId,
        proposal,
        checks: [],
        changes: [],
      },
      { "x-sim-approval-secret": SECRET },
    );
    expect(answer.body.outcome).toBe("purged");
    expect((await only(ticketId)).approval).toMatchObject({
      diff: { purged: true },
      decision: "rejected",
    });
  });

  it("is purged by retention once the ticket is old enough, and only with apply", async () => {
    const { ticketId } = await pending();
    // The year 1998: the cutoff of a run dated 1999-06 reaches only this suite's backdated row.
    await prisma.ticketSubject.update({
      where: { ref: ticketId },
      data: { receivedAt: new Date("1998-01-01T00:00:00Z") },
    });
    const now = new Date("1999-06-01T00:00:00Z");
    const dry = await retention(prisma, { apply: false, now });
    expect(dry.ticketPersonalData).toBeGreaterThanOrEqual(1);
    expect((await only(ticketId)).output).not.toBeNull();
    await retention(prisma, { apply: true, now });
    expect((await only(ticketId)).output).toBeNull();
  });

  it("lets the database refuse a run with two subjects or none", async () => {
    const { ticketId } = await pending();
    const run = await only(ticketId);
    await expect(
      prisma.agentRun.update({ where: { id: run.id }, data: { subjectType: "lead" } }),
    ).rejects.toThrow(/agent_run_one_subject/);
    await expect(
      prisma.agentRun.update({ where: { id: run.id }, data: { ticketId: null } }),
    ).rejects.toThrow(/agent_run_one_subject/);
  });

  it("names one ticket to erase", () => {
    expect(parseEraseArgs(["--ticket", "T-0123abcd", "--apply"])).toEqual({
      target: { ticketRef: "T-0123abcd" },
      apply: true,
    });
    expect(() => parseEraseArgs(["--ticket", "T-1", "--lead", "x"])).toThrow(/usage/);
  });

  it("sends a rejection as approved: false, and two requests at once resume once", async () => {
    const { send, calls, approvalId } = await pending();
    const path = `/approvals/${approvalId}/decision`;
    const both = await Promise.all([
      send("POST", path, decision("reject"), {}),
      send("POST", path, decision("approve"), {}),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(calls.resume).toHaveLength(1);
  });
});

describe("logPath", () => {
  it("keeps the route, drops the query and the ID", async () => {
    const { logPath } = await import("../src/helpdesk/helpdesk.ts");
    expect(logPath("/tickets/TCK-4821/notes?email=jane%40example.com&q=a")).toBe(
      "/tickets/:id/notes",
    );
    expect(logPath(undefined)).toBe("/");
  });
});

import { SimApiError, SimOutcomeUnknownError, type TicketProposal } from "@repo/agent-runtime";
import { describe, expect, it } from "vitest";
import { createHelpdesk, type HelpdeskDeps } from "../src/helpdesk/helpdesk.ts";

/** A stub Sim. Nothing here reaches Sim or a model. */

const TOKEN = "t".repeat(32);
const SECRET = "s".repeat(32);
const PASSCODE = "p".repeat(20);

function setup(over: Partial<{ execute: "conflict" | "unknown" }> = {}) {
  const calls = { execute: [] as string[], resume: [] as unknown[] };
  let paused = true;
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
      return paused
        ? { status: "paused", paused: { points: [{ contextId: "ctx", status: "paused" }] } }
        : { status: "completed" };
    },
    async resume(_w: string, _r: string, options: unknown) {
      calls.resume.push(options);
      paused = false;
      return { runId: "resume-1" };
    },
  } as unknown as HelpdeskDeps["sim"];
  const desk = createHelpdesk({
    sim,
    workflowId: "wf",
    version: 1,
    token: TOKEN,
    approvalSecret: SECRET,
    passcode: PASSCODE,
    sleep: async () => {},
  });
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
  return { desk, send, calls };
}

const intake = {
  externalId: "ext-1",
  subject: "VPN",
  body: "The VPN drops.",
  requester: { name: "Pat Example", email: "pat@staff.example.com" },
};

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
  const created = await context.send("POST", "/tickets", intake);
  const { ticketId, run } = created.body;
  const notification = {
    resumeEndpoint: `http://sim/api/resume/wf/${run.runId}/ctx`,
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
    const first = await send("POST", "/tickets", intake);
    const again = await send("POST", "/tickets", intake);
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
    expect((await send("POST", "/tickets", intake)).body.run.state).toBe("unknown");
  });

  it("refuses a real address, and a request without the token", async () => {
    const { send } = setup();
    const real = { ...intake, requester: { name: "A", email: "a@company.test" } };
    expect((await send("POST", "/tickets", real)).status).toBe(400);
    expect((await send("POST", "/tickets", intake, {})).status).toBe(401);
  });
});

describe("fake helpdesk: the write", () => {
  const patch = { expectedVersion: 1, set: { team: "network", priority: "medium" } };

  it("writes once at the version read; the same write again is refused", async () => {
    const { send } = setup();
    const { ticketId } = (await send("POST", "/tickets", intake)).body;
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
      const { ticketId } = (await send("POST", "/tickets", intake)).body;
      const result = await send("PATCH", `/tickets/${ticketId}`, { expectedVersion: 1, set });
      expect(result.status).toBe(422);
    },
  );

  it("refuses a closed ticket, and one a person changed since the read", async () => {
    const { send, desk } = setup();
    const { ticketId } = (await send("POST", "/tickets", intake)).body;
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
      resumeEndpoint: "http://sim/api/resume/wf/triage_other/ctx",
    };
    expect((await send("POST", "/approvals", other, headers)).status).toBe(422);
  });

  it("lets the first decision win and resumes once", async () => {
    const { send, calls, approvalId } = await pending();
    const path = `/approvals/${approvalId}/decision`;
    const post = (body: unknown) => send("POST", path, body, {});
    expect((await post(decision("approve", "wrong"))).status).toBe(401);
    expect(calls.resume).toHaveLength(0);
    expect((await post(decision("approve"))).body).toMatchObject({ resumeRunId: "resume-1" });
    expect((await post(decision("approve"))).status).toBe(409);
    expect((await post(decision("reject"))).status).toBe(409);
    expect(calls.resume).toEqual([{ contextId: "ctx", input: { approved: true, comment: "" } }]);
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

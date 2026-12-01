import { createHash } from "node:crypto";
import {
  decideApproval,
  ensureProposalRun,
  recordPendingApproval,
} from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleDecision } from "../lib/sim/decision.ts";
import {
  APPROVAL_SECRET_HEADER,
  APPROVAL_TIMESTAMP_HEADER,
  handleApprovalNotification,
} from "../lib/sim/notification.ts";

// /api/sim/approvals and /api/console/approvals/{id} against a real Postgres (PLAN Phase 5, steps 5 and 6).
const portalId = 900000553n;
const contactId = 5530001n;
const secret = "test-approval-secret-0000000000";
const passcode = "test-admin-passcode-00000000";

const proposal = {
  triage_disposition: "qualified",
  hs_lead_status: "OPEN",
  lifecyclestage: "marketingqualifiedlead",
  route: "sales",
  owner: "sales_queue",
  extracted: [{ field: "intent", value: "a demo", evidence: "We want a demo" }],
  rationale: "Asked for a demo.",
  confidence: 0.9,
} as const;

let prisma: PrismaClient;
let runId: string;
let logged: Record<string, unknown>[];

async function cleanup() {
  const lead = { hubspotPortalId: portalId };
  await prisma.approval.deleteMany({ where: { agentRun: { lead } } });
  await prisma.agentRun.deleteMany({ where: { lead } });
  await prisma.lead.deleteMany({ where: lead });
}

beforeAll(() => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await cleanup();
  logged = [];
  const lead = await prisma.lead.create({
    data: {
      source: "hubspot_direct",
      email: "approvals.test@example.com",
      submittedAt: new Date("2026-11-28T10:00:00Z"),
      submittedTimeZone: "UTC",
      submittedAtLocal: "2026-11-28T10:00:00+00:00",
      hubspotPortalId: portalId,
      hubspotContactId: contactId,
    },
  });
  const hash = createHash("sha256").update("web approvals test").digest("hex");
  const ensured = await ensureProposalRun(prisma, {
    leadId: lead.id,
    crmEventId: null,
    crmEventKey: `v1:${hash}`,
    workflowId: "wf-triage",
    version: 1,
    inputHash: hash,
  });
  if (!ensured) throw new Error("no run");
  runId = ensured.run.proposalRunId;
});

const body = (overrides: Record<string, unknown> = {}) => ({
  resumeEndpoint: `http://localhost:3000/api/resume/wf-triage/${runId}/ctx-approval`,
  contactId: String(contactId),
  proposal,
  checks: [{ name: "schema_valid", passed: true, detail: "ok" }],
  changes: [{ property: "triage_disposition", current: null, proposed: "qualified" }],
  ...overrides,
});

function notify(
  payload: unknown,
  header: string | null = secret,
  timestamp: string | null = String(Date.now()),
) {
  const request = new Request("http://localhost:3100/api/sim/approvals", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(header === null ? {} : { [APPROVAL_SECRET_HEADER]: header }),
      ...(timestamp === null ? {} : { [APPROVAL_TIMESTAMP_HEADER]: timestamp }),
    },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  return handleApprovalNotification(request, {
    secret,
    record: (pending) => recordPendingApproval(prisma, pending),
    log: (line) => void logged.push(line),
  });
}

/** A body that never ends, as a caller holding the secret could send. Counts the chunks pulled. */
async function endlessNotification() {
  let pulled = 0;
  const chunk = new Uint8Array(4096).fill(32);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      if (pulled > 5_000) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const request = new Request("http://localhost:3100/api/sim/approvals", {
    method: "POST",
    headers: {
      [APPROVAL_SECRET_HEADER]: secret,
      [APPROVAL_TIMESTAMP_HEADER]: String(Date.now()),
    },
    body,
    duplex: "half",
  } as RequestInit);
  const response = await handleApprovalNotification(request, {
    secret,
    record: (pending) => recordPendingApproval(prisma, pending),
    log: (line) => void logged.push(line),
  });
  return { response, pulled };
}

const approvals = () => prisma.approval.findMany({ where: { agentRun: { proposalRunId: runId } } });

describe("the notification body cap", () => {
  it("stops reading once the body is over the cap", async () => {
    const { response, pulled } = await endlessNotification();
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(100);
  });
});

describe("POST /api/sim/approvals", () => {
  it.each([null, "wrong", `${secret}x`])("refuses the secret %s and stores nothing", async (h) => {
    expect((await notify(body(), h)).status).toBe(401);
    expect(await approvals()).toHaveLength(0);
  });

  it.each([
    ["no timestamp", () => null],
    ["a six-minute-old one", () => String(Date.now() - 6 * 60_000)],
    ["one from the future", () => String(Date.now() + 6 * 60_000)],
    ["seconds instead of milliseconds", () => String(Math.floor(Date.now() / 1000))],
    ["words", () => "now"],
  ])("refuses %s and stores nothing", async (_name, timestamp) => {
    expect((await notify(body(), secret, timestamp())).status).toBe(401);
    expect(await approvals()).toHaveLength(0);
  });

  it("records one pending approval per run, found by the proposal run ID", async () => {
    expect((await notify(body())).status).toBe(200);
    const again = await notify(body());
    expect([again.status, ((await again.json()) as { outcome: string }).outcome]).toEqual([
      200,
      "exists",
    ]);
    const [approval, ...rest] = await approvals();
    expect(rest).toHaveLength(0);
    expect(approval).toMatchObject({ simContextId: "ctx-approval", decision: null });
    expect(approval?.diff).toMatchObject({ contactId: String(contactId), proposal });
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { proposalRunId: runId } });
    expect(run).toMatchObject({ status: "paused", proposedDisposition: "qualified" });
    // Logs carry IDs, never the proposal's text.
    expect(JSON.stringify(logged)).not.toContain("demo");
  });

  it.each([
    ["not JSON", "{", 400],
    ["another shape", { resumeEndpoint: "x" }, 400],
  ])("refuses %s", async (_name, payload, status) => {
    expect((await notify(payload)).status).toBe(status);
  });

  it("refuses an unknown run, another workflow and another contact", async () => {
    const endpoint = (workflow: string, run: string) => ({
      resumeEndpoint: `http://localhost:3000/api/resume/${workflow}/${run}/ctx`,
    });
    expect((await notify(body(endpoint("wf-triage", "triage_nope")))).status).toBe(404);
    expect((await notify(body(endpoint("wf-other", runId)))).status).toBe(409);
    expect((await notify(body({ contactId: "999" }))).status).toBe(409);
    expect(await approvals()).toHaveLength(0);
  });
});

function decide(id: string, fields: Record<string, string>, as: "json" | "form" = "json") {
  const request = new Request(`http://localhost:3100/api/console/approvals/${id}`, {
    method: "POST",
    ...(as === "json"
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(fields) }
      : { body: new URLSearchParams(fields) }),
  });
  return handleDecision(request, id, {
    passcode,
    decide: (approvalId, decision) => decideApproval(prisma, approvalId, decision),
    log: (line) => void logged.push(line),
  });
}

describe("POST /api/console/approvals/{id}", () => {
  let id: string;
  beforeEach(async () => {
    await notify(body());
    id = (await approvals())[0]?.id ?? "";
  });

  it("needs the passcode", async () => {
    expect((await decide(id, { decision: "approve", passcode: "guess" })).status).toBe(401);
    expect((await decide(id, { decision: "approve" })).status).toBe(400);
    expect((await approvals())[0]?.decision).toBeNull();
  });

  it("writes only the Approval row, and a double approve is 409", async () => {
    const first = await decide(id, { decision: "approve", passcode, approver: "A. Admin" });
    expect(first.status).toBe(200);
    for (const decision of ["approve", "reject"]) {
      expect((await decide(id, { decision, passcode })).status).toBe(409);
    }
    const [approval] = await approvals();
    expect(approval).toMatchObject({
      decision: "approved",
      approver: "A. Admin",
      resumedAt: null,
    });
    const run = await prisma.agentRun.findUniqueOrThrow({
      where: { proposalRunId: runId },
      include: { lead: true },
    });
    expect(run.status).toBe("paused");
    expect(run.lead?.triageDisposition).toBeNull();
    expect(JSON.stringify(logged)).not.toContain(passcode);
  });

  it("answers a form with a redirect back to the page", async () => {
    const response = await decide(id, { decision: "reject", passcode }, "form");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/console/approvals?result=decided");
    expect((await approvals())[0]?.decision).toBe("rejected");
  });

  it.each(["not-a-uuid", "00000000-0000-4000-8000-000000000000"])("404 for %s", async (other) => {
    expect((await decide(other, { decision: "approve", passcode })).status).toBe(404);
  });
});

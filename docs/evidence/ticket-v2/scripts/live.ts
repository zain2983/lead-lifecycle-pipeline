// Two live `propose` runs of ticket-triage (the running version), decided through the web console's passcode route
// and the database: one approved, one rejected. **No person clicks here**, and the stored approver says so.
// Needs the web app (:3100), the helpdesk (`pnpm --filter @repo/worker helpdesk`, which also resumes decided runs)
// and the local Sim. Copy to apps/worker/zz-live.ts and run from apps/worker:  pnpm exec tsx zz-live.ts
import { createSimClient } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";

loadRootEnvFile(import.meta.dirname);
const env = loadEnv(["database", "sim", "helpdesk", "consoleAdmin"]);
const prisma = createPrismaClient(env.DATABASE_URL);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 60_000,
});
const workflowId = env.SIM_TICKET_WORKFLOW_ID;
const desk = `http://127.0.0.1:${env.HELPDESK_PORT}`;
const web = "http://localhost:3100";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (label: string, value: unknown = "") =>
  console.log(
    new Date().toISOString(),
    label,
    typeof value === "string" ? value : JSON.stringify(value),
  );

// biome-ignore lint/suspicious/noExplicitAny: evidence prints whatever came back
async function helpdesk(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(`${desk}${path}`, {
    method,
    headers: { authorization: `Bearer ${env.HELPDESK_TOKEN}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json() };
}
const ticketView = async (id: string) => {
  const { requester: _, body: __, ...rest } = (await helpdesk("GET", `/tickets/${id}`)).body;
  return rest;
};
async function consolePost(label: string, approvalId: string, body: object) {
  const r = await fetch(`${web}/api/console/approvals/${approvalId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  say(label, { status: r.status, body: text.slice(0, 300) });
  return r.status;
}

const stamp = Date.now().toString(36);
const cases = [
  {
    decision: "approve",
    ticket: {
      externalId: `v2-vpn-${stamp}`,
      subject: "VPN keeps dropping",
      body: "The VPN drops every few minutes since this morning and I cannot reach the finance system. Call me on +1 201-555-0119.",
      requester: { name: "Casey Moreno", email: "casey.moreno@staff.example.com" },
    },
  },
  {
    decision: "reject",
    ticket: {
      externalId: `v2-printer-${stamp}`,
      subject: "Printer on floor 2",
      body: "Nobody on floor 2 can print since 10:00, the queue just grows.",
      requester: { name: "Robin Vale", email: "robin.vale@staff.example.com" },
    },
  },
] as const;

const done: string[] = [];
for (const { decision, ticket } of cases) {
  console.log(`\n== ${decision}`);
  const first = await helpdesk("POST", "/tickets", ticket);
  say("intake", first);
  const { ticketId, run } = first.body;
  let row = null;
  for (let i = 0; i < 90 && !row; i++) {
    await sleep(1000);
    row = await prisma.agentRun.findUnique({
      where: { proposalRunId: run.runId },
      include: { approval: true },
    });
    if (!row?.approval) row = null;
  }
  if (!row?.approval) throw new Error("no approval row arrived");
  const approval = row.approval;
  say("database: run and pending approval", {
    subjectType: row.subjectType,
    workflowVersion: row.workflowVersion,
    mode: row.mode,
    status: row.status,
    proposedDisposition: row.proposedDisposition,
    decision: approval.decision,
    resumeRunId: row.resumeRunId,
  });
  say("sim run", { status: (await sim.getRun(workflowId, run.runId)).status });
  say("ticket before", await ticketView(ticketId));
  const body = {
    decision,
    passcode: env.ADMIN_PASSCODE,
    approver: "script run by an AI coding agent (no person clicked)",
    comment: "ticket v2 live check",
  };
  const other = decision === "approve" ? "reject" : "approve";
  await consolePost("wrong passcode", approval.id, { ...body, passcode: "not-the-passcode" });
  await consolePost(decision, approval.id, body);
  await consolePost(`${decision} again`, approval.id, body);
  await consolePost(`${other} afterwards`, approval.id, { ...body, decision: other });
  let after = null;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    after = await prisma.agentRun.findUnique({
      where: { proposalRunId: run.runId },
      include: { approval: true },
    });
    if (after?.resumeRunId && after.approval?.resumedAt) break;
  }
  say("database after", {
    status: after?.status,
    resumeRunId: after?.resumeRunId,
    decision: after?.approval?.decision,
    approver: after?.approval?.approver,
    decidedAt: after?.approval?.decidedAt,
    resumedAt: after?.approval?.resumedAt,
  });
  if (after?.resumeRunId) {
    const end = await sim.getRun(workflowId, after.resumeRunId, { includeOutput: true });
    const out = (end.output as { data?: Record<string, unknown> })?.data ?? end.output;
    say("resume run", {
      status: end.status,
      version: end.version,
      outcome: (out as { outcome?: string })?.outcome,
      written: (out as { written?: unknown })?.written ?? null,
      outputCheck: (out as { outputCheck?: unknown })?.outputCheck ?? null,
    });
  }
  say("ticket after", await ticketView(ticketId));
  done.push(run.runId);
}
console.log("\n== the same run ID again, after both ended");
for (const runId of done) {
  await sim
    .execute(workflowId, {
      runId,
      version: env.SIM_TICKET_WORKFLOW_VERSION,
      input: { ticketId: "x", mode: "propose" },
    })
    .then(
      () => say(`${runId}: execute again`, "ACCEPTED (unexpected)"),
      (e: { status?: number; message: string }) =>
        say(`${runId}: execute again`, { status: e.status, message: e.message }),
    );
}
console.log("\nrun IDs", done.join(" "));
await prisma.$disconnect();

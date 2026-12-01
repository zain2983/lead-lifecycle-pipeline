// One approved and one rejected live `propose` run through the fake helpdesk. **No person clicks here**, and the
// stored approver says so. Copy to apps/worker/zz-live.ts and run it from apps/worker while the helpdesk
// (`pnpm --filter @repo/worker helpdesk`) and the local Sim are up:  pnpm exec tsx zz-live.ts
import { createSimClient, ticketRunResultSchema } from "@repo/agent-runtime";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";

loadRootEnvFile();
const env = loadEnv(["sim", "helpdesk", "consoleAdmin"]);
const sim = createSimClient({
  baseUrl: env.SIM_BASE_URL,
  apiKey: env.SIM_API_KEY,
  timeoutMs: 60_000,
});
const workflowId = env.SIM_TICKET_WORKFLOW_ID;
const desk = `http://127.0.0.1:${env.HELPDESK_PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (label: string, value: unknown = "") =>
  console.log(
    new Date().toISOString(),
    label,
    typeof value === "string" ? value : JSON.stringify(value),
  );

// biome-ignore lint/suspicious/noExplicitAny: evidence prints whatever came back
async function call(method: string, path: string, body?: unknown, auth = true): Promise<any> {
  const response = await fetch(`${desk}${path}`, {
    method,
    headers: auth ? { authorization: `Bearer ${env.HELPDESK_TOKEN}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
const ticketView = async (id: string) => {
  const { requester: _, body: __, ...rest } = (await call("GET", `/tickets/${id}`)).body;
  return rest;
};
const expectError = async (label: string, work: () => Promise<unknown>) => {
  try {
    say(label, { unexpected: await work() });
  } catch (error) {
    const e = error as { status?: number; code?: string; detailCode?: string; message: string };
    say(label, { status: e.status, code: e.code, detailCode: e.detailCode, message: e.message });
  }
};

async function untilFinal(runId: string) {
  for (let i = 0; i < 60; i++) {
    const status = await sim.getRun(workflowId, runId, { includeOutput: true });
    if (["completed", "failed", "cancelled"].includes(status.status)) return status;
    await sleep(1000);
  }
  throw new Error(`${runId} did not end`);
}

const stamp = Date.now().toString(36);
const cases = [
  {
    decision: "approve",
    ticket: {
      externalId: `live-vpn-${stamp}`,
      subject: "VPN keeps dropping",
      body: "The VPN drops every few minutes since this morning and I cannot reach the finance system. Call me on +1 201-555-0119.",
      requester: { name: "Casey Moreno", email: "casey.moreno@staff.example.com" },
    },
  },
  {
    decision: "reject",
    ticket: {
      externalId: `live-printer-${stamp}`,
      subject: "Printer on floor 2",
      body: "Nobody on floor 2 can print since 10:00, the queue just grows.",
      requester: { name: "Robin Vale", email: "robin.vale@staff.example.com" },
    },
  },
] as const;

const done: { ticketId: string; runId: string; contextId: string }[] = [];
for (const { decision, ticket } of cases) {
  console.log(`\n== ${decision}`);
  const first = await call("POST", "/tickets", ticket);
  say("intake", first);
  say("the same intake again", await call("POST", "/tickets", ticket));
  const { ticketId, run } = first.body;
  // biome-ignore lint/suspicious/noExplicitAny: the helpdesk's approval
  let approval: any;
  for (let i = 0; i < 60 && !approval; i++) {
    await sleep(1000);
    const list = (await call("GET", "/approvals")).body.approvals;
    approval = list.find((a: { runId: string }) => a.runId === run.runId);
  }
  if (!approval) throw new Error("no approval arrived");
  say("pending approval", approval);
  say("run status", (await sim.getRun(workflowId, run.runId)).status);
  say("ticket before", await ticketView(ticketId));
  const path = `/approvals/${approval.id}/decision`;
  const body = {
    decision,
    passcode: env.ADMIN_PASSCODE,
    approver: "script run by an AI coding agent (no person clicked)",
    comment: "ticket-triage live check",
  };
  const other = decision === "approve" ? "reject" : "approve";
  say("wrong passcode", await call("POST", path, { ...body, passcode: "not-the-passcode" }, false));
  const decided = await call("POST", path, body, false);
  say(decision, decided);
  say(`${decision} again`, await call("POST", path, body, false));
  say(`${other} afterwards`, await call("POST", path, { ...body, decision: other }, false));
  const end = await untilFinal(decided.body.resumeRunId);
  const output = (end.output as { data?: unknown })?.data ?? end.output;
  const result = ticketRunResultSchema.parse(output);
  say("resume run ended", {
    status: end.status,
    outcome: result.outcome,
    checks: result.checks.map((c) => `${c.name}:${c.passed}`),
    quoteCheck: result.quoteCheck,
    replyCheck: result.replyCheck,
    written: result.written ?? null,
  });
  say("ticket after", await ticketView(ticketId));
  done.push({ ticketId, runId: run.runId, contextId: approval.contextId });
}

console.log("\n== retries, after both runs ended");
for (const { ticketId, runId, contextId } of done) {
  await expectError(`${ticketId}: execute the same run ID`, () =>
    sim.execute(workflowId, {
      runId,
      version: env.SIM_TICKET_WORKFLOW_VERSION,
      input: { ticketId, mode: "propose" },
    }),
  );
  await expectError(`${ticketId}: resume the pause point again`, () =>
    sim.resume(workflowId, runId, { contextId, input: { approved: true, comment: "again" } }),
  );
}
const [written] = done;
if (!written) throw new Error("no runs");
say(
  "the approved write sent again (old version)",
  await call("PATCH", `/tickets/${written.ticketId}`, {
    expectedVersion: 1,
    set: { team: "network" },
  }),
);
say(
  "a write that closes the ticket",
  await call("PATCH", `/tickets/${written.ticketId}`, {
    expectedVersion: 2,
    set: { status: "closed" },
  }),
);
for (const { ticketId } of done) say("ticket at the end", await ticketView(ticketId));
console.log("\nrun IDs", done.map((d) => d.runId).join(" "));

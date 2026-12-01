import { randomUUID } from "node:crypto";
import type { TicketProposal } from "@repo/agent-runtime";
import { decideApproval, ensureTicketRun, recordPendingApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Proposal,
  proposedLabel,
  SUBJECT_SELECT,
  subjectLabel,
} from "../lib/console/approvals-view.tsx";
import { handleDecision } from "../lib/sim/decision.ts";
import { handleApprovalNotification } from "../lib/sim/notification.ts";

// The console and the approval route on a ticket's approval (ADR 0019), against a real Postgres.
const passcode = "test-admin-passcode-00000000";
const secret = "test-sim-approval-secret-000000";
const externalId = `web-ticket-${randomUUID()}`;
const ref = `T-${randomUUID().slice(0, 12)}`;
const workflowId = `wf-ticket-web-${randomUUID().slice(0, 8)}`;

const proposal: TicketProposal = {
  category: "network",
  impact: "team",
  work_blocked: true,
  priority: "high",
  team: "network",
  extracted: [{ field: "symptom", value: "VPN drops for Sam", evidence: "words from the ticket" }],
  suggested_reply: "A draft reply to the requester.",
  rationale: "A rationale in free text.",
  confidence: 0.9,
};
const diff = {
  ticketId: ref,
  proposal,
  checks: [{ name: "schema_valid" as const, passed: true, detail: "ok" }],
  changes: [{ property: "team", current: null, proposed: "network" }],
};

let prisma: PrismaClient;
let runId: string;
let approvalId: string;

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const ensured = await ensureTicketRun(prisma, {
    externalId,
    ref,
    workflowId,
    version: 1,
    inputHash: "0".repeat(64),
  });
  if (!ensured) throw new Error("purged");
  runId = ensured.run.proposalRunId;
  const recorded = await recordPendingApproval(prisma, {
    workflowId,
    proposalRunId: runId,
    contextId: "ctx",
    diff,
  });
  if (recorded.outcome !== "created") throw new Error(recorded.outcome);
  approvalId = recorded.approvalId;
});
afterAll(async () => {
  await prisma.approval.deleteMany({ where: { agentRun: { workflowId } } });
  await prisma.agentRun.deleteMany({ where: { workflowId } });
  await prisma.ticketSubject.deleteMany({ where: { externalId } });
  await prisma.$disconnect();
});

const read = () =>
  prisma.approval.findUniqueOrThrow({
    where: { id: approvalId },
    include: { agentRun: { include: SUBJECT_SELECT } },
  });

describe("a ticket in the console", () => {
  it("names the subject by type and helpdesk ID, and shows closed values only", async () => {
    const approval = await read();
    expect(subjectLabel(approval.agentRun)).toBe(`Ticket ${ref}`);
    expect(proposedLabel(approval.agentRun)).toBe("network");
    const html = renderToStaticMarkup(
      createElement(Proposal, { subject: "ticket", diff: approval.diff }),
    );
    expect(html).toContain("network");
    expect(html).toContain("Suggested reply: ");
    expect(html).toContain("schema_valid passed");
    for (const text of ["Sam", "words from the ticket", "A draft reply", "A rationale"]) {
      expect(html).not.toContain(text);
    }
  });

  it("says a purged proposal isn't available, and never reads a ticket's as a lead's", () => {
    for (const [subject, shown] of [
      ["ticket", { purged: true }],
      ["lead", diff],
    ] as const) {
      const html = renderToStaticMarkup(createElement(Proposal, { subject, diff: shown }));
      expect(html).toContain("available");
      expect(html).not.toContain("A rationale");
    }
  });

  it("refuses a lead notification for a ticket's run", async () => {
    const response = await handleApprovalNotification(
      new Request("http://localhost:3100/api/sim/approvals", {
        method: "POST",
        headers: { "x-sim-approval-secret": secret, "x-webhook-timestamp": String(Date.now()) },
        body: JSON.stringify({
          resumeEndpoint: `http://localhost:3000/api/resume/${workflowId}/${runId}/ctx`,
          contactId: null,
          proposal: {
            triage_disposition: "spam",
            hs_lead_status: "unchanged",
            lifecyclestage: "unchanged",
            route: "discard",
            owner: "none",
            extracted: [],
            rationale: "x",
            confidence: 0.9,
          },
          checks: [],
          changes: [],
        }),
      }),
      {
        secret,
        record: (pending) => recordPendingApproval(prisma, pending),
        log: () => {},
      },
    );
    expect(response.status).toBe(409);
    expect((await read()).diff).toMatchObject({ ticketId: ref });
  });

  it("takes the decision behind the passcode, once", async () => {
    const decide = (code: string, decision: "approve" | "reject") =>
      handleDecision(
        new Request(`http://localhost:3100/api/console/approvals/${approvalId}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision, passcode: code }),
        }),
        approvalId,
        { passcode, decide: (id, d) => decideApproval(prisma, id, d), log: () => {} },
      );
    expect((await decide("guess", "approve")).status).toBe(401);
    expect((await decide(passcode, "approve")).status).toBe(200);
    expect((await decide(passcode, "reject")).status).toBe(409);
    expect(await read()).toMatchObject({ decision: "approved", resumedAt: null });
  });
});

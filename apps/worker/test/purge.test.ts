import { randomUUID } from "node:crypto";
import {
  decideApproval,
  ensureProposalRun,
  finishAgentRun,
  recordPendingApproval,
} from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { purgeLeadPii } from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { migratePgBoss } from "@repo/queue";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startProposalRun } from "../src/propose.ts";
import { CHANGES, cleanupPortal, fakeSim, PROPOSAL, seedLead } from "./helpers/fake-sim.ts";

// `contact.privacyDeletion` against what Phase 5 stores (PLAN Phase 5): the agent tables, which quote the
// lead's text, and pg-boss job outputs.
const portalId = 900000554n;
const contactId = 5540001n;
const TEXT = "We want a demo";
const queue = "phase5-purge-test";

let prisma: PrismaClient;
let ids: Awaited<ReturnType<typeof seedLead>>;
let runId: string;

const cleanup = async () => {
  await cleanupPortal(prisma, portalId);
  await prisma.$executeRaw`DELETE FROM pgboss.job WHERE data->>'portalId' = ${String(portalId)}`;
};
beforeAll(async () => {
  await migratePgBoss(loadEnv(["databaseDirect"]).DIRECT_URL);
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
});
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await cleanup();
  ids = await seedLead(prisma, portalId, contactId);
  const started = await startProposalRun(
    { prisma, sim: fakeSim().client, workflowId: "wf-triage", version: 1, portalId },
    {
      leadId: ids.lead.id,
      portalId,
      contactId,
      crmEventId: ids.event.id,
      crmEventKey: ids.key,
    },
  );
  if (started.propose !== "started") throw new Error("not started");
  runId = started.runId;
});

const pending = () => ({
  workflowId: "wf-triage",
  proposalRunId: runId,
  contextId: "ctx",
  diff: { contactId: String(contactId), proposal: PROPOSAL, checks: [], changes: CHANGES },
});
const purge = () => prisma.$transaction((tx) => purgeLeadPii(tx, portalId, contactId));
const stored = async () => {
  const run = await prisma.agentRun.findUniqueOrThrow({
    where: { proposalRunId: runId },
    include: { approval: true },
  });
  const jobs = await prisma.$queryRaw<unknown[]>`
    SELECT data, output, source_output FROM pgboss.job WHERE data->>'portalId' = ${String(portalId)}`;
  return { run, jobs, text: JSON.stringify([run.output, run.error, run.approval?.diff, jobs]) };
};

/** A job row as pg-boss leaves a dead-letter copy, holding an error that quotes the lead. */
const addJob = () =>
  prisma.$executeRaw`
  INSERT INTO pgboss.queue (name, policy, retry_limit, retry_delay, retry_backoff, expire_seconds,
    retention_seconds, deletion_seconds, partition, table_name)
  SELECT ${queue}, 'standard', 0, 0, false, 900, 1209600, 604800, false, 'job_common'
  ON CONFLICT (name) DO NOTHING`.then(
    () => prisma.$executeRaw`
    INSERT INTO pgboss.job (id, name, data, state, output, source_output)
    VALUES (${randomUUID()}::uuid, ${queue},
      ${JSON.stringify({ portalId: String(portalId), contactId: String(contactId) })}::jsonb,
      'failed', ${JSON.stringify({ message: TEXT })}::jsonb, ${JSON.stringify({ message: TEXT })}::jsonb)`,
  );

describe("purgeLeadPii and the agent's records", () => {
  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM pgboss.queue WHERE name = ${queue}`;
  });

  it("empties the proposal, the diff, the comment and job outputs, and keeps IDs and status", async () => {
    const recorded = await recordPendingApproval(prisma, pending());
    if (recorded.outcome !== "created") throw new Error(recorded.outcome);
    await decideApproval(prisma, recorded.approvalId, {
      approved: true,
      approver: "test admin",
      comment: `quotes: ${TEXT}`,
    });
    await addJob();
    expect((await stored()).text).toContain(TEXT);

    await purge();
    const after = await stored();
    expect(after.text).not.toContain(TEXT);
    expect(after.jobs).toHaveLength(1);
    expect(after.run).toMatchObject({
      status: "paused",
      output: null,
      error: null,
      proposedDisposition: "qualified",
      approval: {
        diff: { purged: true },
        comment: null,
        // Approved but not yet resumed: it must not be written any more.
        decision: "rejected",
        approver: "privacy-purge",
      },
    });
    await expect(purge()).resolves.toMatchObject({ alreadyPurged: true });
  });

  it("keeps the decision of an approval already resumed", async () => {
    const recorded = await recordPendingApproval(prisma, pending());
    if (recorded.outcome !== "created") throw new Error(recorded.outcome);
    await decideApproval(prisma, recorded.approvalId, { approved: true, approver: "test admin" });
    await prisma.approval.update({
      where: { id: recorded.approvalId },
      data: { resumedAt: new Date() },
    });
    await purge();
    expect((await stored()).run.approval).toMatchObject({
      decision: "approved",
      approver: "test admin",
      diff: { purged: true },
    });
  });

  it("stores nothing that arrives after the purge", async () => {
    await purge();
    expect(await recordPendingApproval(prisma, pending())).toMatchObject({ outcome: "purged" });
    const { run } = await stored();
    await finishAgentRun(prisma, run.id, {
      status: "completed",
      result: {
        outcome: "rejected",
        mode: "propose",
        contactId: String(contactId),
        proposal: PROPOSAL,
        checks: [],
        changes: CHANGES,
      },
      error: { message: TEXT },
    });
    const after = await stored();
    expect(after.text).not.toContain(TEXT);
    expect(after.run).toMatchObject({
      status: "completed",
      output: null,
      error: null,
      approval: { decision: "rejected", approver: "privacy-purge", diff: { purged: true } },
    });
    expect(
      await ensureProposalRun(prisma, {
        leadId: ids.lead.id,
        crmEventId: null,
        crmEventKey: ids.key,
        workflowId: "wf-triage",
        version: 2,
        inputHash: "0",
      }),
    ).toBeNull();
  });
});

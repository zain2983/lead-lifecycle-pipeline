import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LogDetail } from "@repo/agent-runtime";
import { describe, expect, it } from "vitest";
import { promote, readCandidates, snapshotFromLog } from "../src/promote.ts";

// Offline, with a stand-in database and log: the shape of the Context block's output.
const log = (emailDomain: string) =>
  ({
    traceSpans: [
      {
        name: "Workflow Execution",
        children: [
          {
            name: "Context",
            output: {
              result: {
                contactId: "101",
                source: "hubspot",
                lead: {
                  emailDomain,
                  jobTitle: "Controller",
                  companyName: null,
                  message: "Call +1 201-555-0101 or write to pat@buyer.example.com",
                  company: null,
                  serviceArea: [],
                  possibleDuplicates: [],
                },
                current: { lifecyclestage: "lead", hs_lead_status: null, triage_disposition: null },
                optedOut: false,
                sensitive: true,
              },
            },
          },
        ],
      },
    ],
  }) as unknown as LogDetail;

const approvalId = "11111111-2222-3333-4444-555555555555";
const prismaWith = (approval: { decision: string | null; piiPurgedAt?: Date }) => {
  const upserts: unknown[] = [];
  const prisma = {
    approval: {
      findUniqueOrThrow: async () => ({
        id: approvalId,
        decision: approval.decision,
        comment: "wrong: this is a test",
        diff: {
          contactId: "101",
          checks: [],
          changes: [],
          proposal: {
            triage_disposition: "qualified",
            hs_lead_status: "OPEN",
            lifecyclestage: "marketingqualifiedlead",
            route: "sales",
            owner: "sales_queue",
            extracted: [],
            rationale: "Asked for a demo.",
            confidence: 0.9,
          },
        },
        agentRun: {
          proposalRunId: "triage_x",
          lead: { piiPurgedAt: approval.piiPurgedAt ?? null },
        },
      }),
    },
    evalCase: { upsert: async (args: unknown) => upserts.push(args) },
  };
  return { prisma: prisma as unknown as Parameters<typeof promote>[0]["prisma"], upserts };
};
const sim = {
  getLog: async () => ({ ...log("buyer.example.com"), httpStatus: 200, requestId: null }),
};

describe("promote", () => {
  it("rebuilds what the model saw, redacted", () => {
    expect(snapshotFromLog(log("buyer.example.com"))).toEqual({
      emailDomain: "buyer.example.com",
      jobTitle: "Controller",
      message: "Call <redacted phone> or write to <redacted>@buyer.example.com",
      lifecycleStage: "lead",
      optedOut: false,
      sensitive: true,
    });
  });

  it("refuses a lead outside the reserved domains", () => {
    expect(() => snapshotFromLog(log("real-company.com"))).toThrow(/synthetic/);
  });

  it("adds one unlabelled candidate per rejected approval", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "promote-"));
    const file = path.join(dir, "candidates.json");
    try {
      const { prisma, upserts } = prismaWith({ decision: "rejected" });
      const first = await promote({ prisma, sim, file }, approvalId);
      const again = await promote({ prisma, sim, file }, approvalId);
      expect([first.added, again.added]).toEqual([true, false]);
      expect(readCandidates(file)).toHaveLength(1);
      expect(first.candidate).toMatchObject({
        key: "candidate-11111111",
        expected: null,
        rejected: { disposition: "qualified", comment: "wrong: this is a test" },
      });
      expect(upserts).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an approval that wasn't rejected, and a purged lead", async () => {
    for (const decision of ["approved", null]) {
      await expect(promote({ ...prismaWith({ decision }), sim }, approvalId)).rejects.toThrow(
        /not rejected/,
      );
    }
    const purged = prismaWith({ decision: "rejected", piiPurgedAt: new Date() });
    await expect(promote({ ...purged, sim }, approvalId)).rejects.toThrow(/purged/);
  });
});

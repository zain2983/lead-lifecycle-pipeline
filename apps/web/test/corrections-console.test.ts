import { loadEnv } from "@repo/core";
import { batchFingerprint, decideBatch, loadBatch } from "@repo/corrections/review";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleCorrectionDecision } from "../lib/console/correction-decision.ts";
import { CorrectionsView } from "../lib/console/corrections-view.tsx";

// The Corrections page and its decision route against a real Postgres (PLAN Phase 12.5).
const passcode = "test-admin-passcode-00000000";
let prisma: PrismaClient;
let batchId: string;
const orderId = "f".repeat(32);

beforeAll(async () => {
  prisma = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const lead = await prisma.lead.create({
    data: {
      source: "hubspot_direct",
      email: "corrections.console@example.com",
      submittedAt: new Date("2026-11-28T10:00:00Z"),
      submittedTimeZone: "UTC",
      submittedAtLocal: "2026-11-28T10:00:00+00:00",
    },
  });
  const event = await prisma.conversionEvent.create({
    data: {
      leadId: lead.id,
      eventId: `${lead.id.replaceAll("-", "")}${orderId}`,
      action: "mql",
      tier: "secondary",
      recordedBy: "simulated_triage",
      eventTime: new Date("2026-11-29T10:00:00Z"),
      routingDecision: {},
      ruleVersion: "test",
    },
  });
  const batch = await prisma.correctionBatch.create({
    data: {
      destination: "google",
      path: "ui_file",
      ruleVersion: "disposition-1+gads-adjustments-1",
      filePath: "/somewhere/private/google-retractions_test.csv",
      items: {
        create: {
          conversionEventId: event.id,
          kind: "retract",
          reason: "spam",
          status: "cannot_adjust_original_not_recorded",
          result: {
            confirmation: { kind: "person", by: "op", at: "", evidenceRef: "operator" },
            original: { state: "rejected", ingestSent: true, reason: "FAILED" },
            why: "Google refused the original",
            deadline: "2027-01-22T10:00:00.000Z",
            row: {
              orderId: event.eventId,
              conversionName: "synthetic_mql",
              adjustmentTime: "2026-11-30 12:00:00+0000",
            },
          },
        },
      },
    },
  });
  batchId = batch.id;
});
// The ledger is append-only, so the lead and event stay; the batch goes.
afterAll(async () => {
  await prisma.correctionItem.deleteMany({ where: { batchId } });
  await prisma.correctionBatch.delete({ where: { id: batchId } });
  await prisma.$disconnect();
});

const shown = async () => {
  const batch = await loadBatch(prisma, batchId);
  if (!batch) throw new Error("no batch");
  return batch;
};
const post = async (fields: Record<string, string>) => {
  const response = await handleCorrectionDecision(
    new Request(`http://localhost:3100/api/console/corrections/${batchId}`, {
      method: "POST",
      body: new URLSearchParams({
        decision: "approve",
        approver: "a person",
        passcode,
        fingerprint: batchFingerprint(await shown()),
        ...fields,
      }),
    }),
    batchId,
    { passcode, decide: (id, d) => decideBatch(prisma, id, d), log: () => {} },
  );
  expect(response.status).toBe(303);
  return response.headers.get("location")?.split("result=")[1];
};

describe("the corrections console", () => {
  it("shows the batch with its file and statuses, ready for a decision", async () => {
    const html = renderToStaticMarkup(createElement(CorrectionsView, { batches: [await shown()] }));
    expect(html).toContain("cannot_adjust_original_not_recorded");
    expect(html).toContain("synthetic_mql,2026-11-30 12:00:00+0000,RETRACT,,");
    expect(html).toContain("google-retractions_test.csv");
    // The file's name, not the operator's path.
    expect(html).not.toContain("/somewhere/private");
    expect(html).toContain('name="passcode"');
  });

  it("needs the passcode, a name and the batch as shown; the first decision wins", async () => {
    expect(await post({ passcode: "wrong" })).toBe("wrong_passcode");
    expect(await post({ approver: " " })).toBe("invalid");
    expect(await post({ fingerprint: "0".repeat(64) })).toBe("changed");
    expect((await shown()).decision).toBeNull();
    expect(await post({})).toBe("decided");
    expect(await post({ decision: "reject" })).toBe("already_decided");
    const batch = await shown();
    expect(batch).toMatchObject({ decision: "approved", approver: "a person" });
    const html = renderToStaticMarkup(createElement(CorrectionsView, { batches: [batch] }));
    expect(html).not.toContain("<form");
  });
});

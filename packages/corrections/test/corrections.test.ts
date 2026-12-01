import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { purgeLeadPii } from "@repo/crm-hubspot";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWorld, type World } from "../../destinations/delivery/test/helpers.ts";
import { fileSha256, formatAdjustmentTime, renderRetractionFile } from "../src/adjustment-file.ts";
import { type PrepareOptions, prepareCorrections } from "../src/prepare.ts";
import { batchFingerprint, decideBatch, itemRecord, loadBatch } from "../src/review.ts";
import { checkRestatements, exportBatch, recordUpload, submitRestatements } from "../src/submit.ts";
import { recordUploadResults, recordUploadStatus } from "../src/upload-results.ts";

// Real Postgres and the real delivery code, against fake destinations. Every click ID is synthetic.
let world: World;
let outDir: string;
beforeEach(async () => {
  world = await startWorld();
  outDir = await mkdtemp(join(tmpdir(), "corrections-"));
});
afterEach(async () => {
  await world.close();
  await rm(outDir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const later = (hours: number) => {
  world.clock.now = new Date(world.clock.now.getTime() + hours * HOUR);
};
const prepare = (over: Partial<PrepareOptions> = {}) =>
  prepareCorrections(world.prisma, {
    outDir,
    portalId: world.portalId,
    now: () => world.clock.now,
    ...over,
  });
const restateDeps = () => ({
  prisma: world.prisma,
  google: world.deps.google as NonNullable<typeof world.deps.google>,
  clientFor: world.deps.clientFor,
  now: () => world.clock.now,
});

type Answer = "SUCCESS" | "FAILED" | "PROCESSING";

/** One synthetic lead with one recorded conversion, delivered to both fakes and, for Google, answered. */
async function delivered(options: { answer?: Answer; stage?: string; seed?: number } = {}) {
  const contact = world.seededContact(
    (l) => l.vertical === "b2b_saas",
    options.seed ? { email: `corrections.${options.seed}@example.net` } : {},
    options.seed ?? 42,
  );
  const job = await world.change({
    objectId: contact.id,
    value: options.stage ?? "marketingqualifiedlead",
  });
  world.google.willAnswer(options.answer ?? "SUCCESS");
  const sent = await world.run("google", job);
  await world.run("meta", job);
  if (options.answer !== "PROCESSING") await world.runNext();
  const event = await world.prisma.conversionEvent.findUniqueOrThrow({
    where: { id: sent.conversionEventId },
  });
  return { contact, job, event, leadId: event.leadId };
}

/** An agent's `spam` proposal, approved by a person (what Phase 5 stores). */
async function approvedProposal(
  leadId: string,
  options: { disposition?: "spam" | "duplicate"; evidence?: boolean } = {},
) {
  const disposition = options.disposition ?? "spam";
  const run = await world.prisma.agentRun.create({
    data: {
      leadId,
      workflowId: "test",
      workflowVersion: 1,
      mode: "propose",
      proposalRunId: `triage_${leadId}`,
      inputHash: "0".repeat(64),
      status: "completed",
      proposedDisposition: disposition,
    },
  });
  return world.prisma.approval.create({
    data: {
      agentRunId: run.id,
      simContextId: "ctx",
      decision: "approved",
      approver: "console admin",
      decidedAt: world.clock.now,
      diff: {
        contactId: null,
        checks: [],
        changes: [],
        proposal: {
          triage_disposition: disposition,
          hs_lead_status: "UNQUALIFIED",
          lifecyclestage: "lead",
          route: "discard",
          owner: "sales_queue",
          extracted:
            options.evidence === false
              ? []
              : [{ field: "intent", value: "advertising", evidence: "Buy our backlinks" }],
          rationale: "An unsolicited offer.",
          confidence: 0.97,
        },
      },
    },
  });
}

const approve = async (batchId: string) => {
  const batch = await loadBatch(world.prisma, batchId);
  if (!batch) throw new Error("no batch");
  return decideBatch(
    world.prisma,
    batchId,
    { approved: true, approver: "an operator", fingerprint: batchFingerprint(batch) },
    world.clock.now,
  );
};

describe("a confirmed-spam lead (Phase 12's done-when)", () => {
  it("ends as an approved, versioned retraction file and cannot_adjust_original_not_recorded", async () => {
    // A synthetic click matches nothing, so Google (the fake, as documented) refuses the original.
    const { contact, event, leadId } = await delivered({ answer: "FAILED" });
    await approvedProposal(leadId);

    // Under 24 hours after it reached Google: no Google item yet.
    const early = await prepare();
    expect(early.decisions).toMatchObject([
      { leadId, action: "retract", ruleVersion: "disposition-1" },
    ]);
    expect(early.batches.map((b) => b.path)).toEqual(["not_correctable"]);
    expect(early.waiting).toMatchObject([{ conversionEventId: event.id }]);

    later(25);
    const result = await prepare();
    expect(result.batches).toMatchObject([
      {
        destination: "google",
        path: "ui_file",
        items: [
          {
            conversionEventId: event.id,
            status: "cannot_adjust_original_not_recorded",
            inFile: true,
          },
        ],
      },
    ]);
    const batchId = result.batches[0]?.id as string;
    expect(await approve(batchId)).toBe("decided");
    expect(await approve(batchId)).toBe("already_decided");

    const exported = await exportBatch(world.prisma, batchId);
    expect(basename(exported.filePath)).toMatch(
      /^google-retractions_disposition-1\+gads-adjustments-1_[0-9a-f]{8}_[0-9a-f]{12}\.csv$/,
    );
    const text = await readFile(exported.filePath, "utf8");
    expect(text).toBe(
      "Order ID,Conversion Name,Adjustment Time,Adjustment Type,Adjusted Value,Adjusted Value Currency\n" +
        // The time of the approval (after the status poll, 12:30), after the conversion; with its offset.
        `${event.eventId},synthetic_mql,2026-11-30 12:30:00+0000,RETRACT,,\n`,
    );
    expect(exported).toMatchObject({ sha256: fileSha256(text), rows: 1 });
    expect(basename(exported.filePath)).toContain(exported.sha256.slice(0, 12));
    // No identifier of the person or the click in the file.
    expect(text).not.toMatch(/gclid|@/);

    const batch = await loadBatch(world.prisma, batchId);
    expect(batch).toMatchObject({
      decision: "approved",
      approver: "an operator",
      ruleVersion: "disposition-1+gads-adjustments-1",
      submittedAt: null,
    });
    expect(batch?.items[0]).toMatchObject({
      kind: "retract",
      reason: "spam",
      status: "cannot_adjust_original_not_recorded",
    });
    expect(itemRecord(batch?.items[0]?.result).original).toMatchObject({
      state: "rejected",
      ingestSent: true,
    });

    // Meta: recorded as not correctable.
    const meta = await world.prisma.correctionItem.findMany({
      where: { conversionEventId: event.id, batch: { destination: "meta" } },
      include: { batch: true },
    });
    expect(meta).toMatchObject([
      { status: "not_correctable", batch: { path: "not_correctable", decision: null } },
    ]);

    // Running it again makes nothing new, and the upload is recorded without changing the honest status.
    expect((await prepare()).batches).toEqual([]);
    expect(await recordUpload(world.prisma, batchId, world.clock.now)).toEqual({
      submitted: 0,
      quarantined: 0,
    });
    await expect(recordUpload(world.prisma, batchId)).rejects.toThrow(/once/);

    // The lead sends nothing more.
    const sends = world.google.ingests.length;
    const sql = await world.change({ objectId: contact.id });
    expect(await world.run("google", sql)).toMatchObject({
      state: "not_sent_policy",
      reason: "lead_retracted",
    });
    expect(world.google.ingests).toHaveLength(sends);
  });
});

describe("Google's answer to an uploaded file", () => {
  /** An approved retraction batch of two recorded conversions, with its upload recorded. */
  async function uploadedBatch() {
    for (const seed of [11, 12]) {
      const { leadId } = await delivered({ seed });
      await approvedProposal(leadId);
    }
    later(25);
    const batch = (await prepare()).batches.find((b) => b.destination === "google");
    const batchId = batch?.id as string;
    await approve(batchId);
    const lines = (await readFile(batch?.filePath as string, "utf8")).trimEnd().split("\n");
    await recordUpload(world.prisma, batchId, world.clock.now);
    /** The uploaded file with a Results column, as the help page describes the download. */
    const resultFile = (...results: string[]) =>
      [
        `${lines[0]},Results`,
        ...lines.slice(1, results.length + 1).map((line, i) => `${line},${results[i]}`),
      ].join("\r\n");
    const statuses = async () =>
      (await loadBatch(world.prisma, batchId))?.items.map((item) => ({
        status: item.status,
        upload: itemRecord(item.result).upload as { resultText?: string; source?: string },
      }));
    const events = lines.slice(1).map((line) => line.split(",")[0] as string);
    return { batchId, resultFile, statuses, events };
  }
  const record = (batchId: string, content: string, successText?: string) =>
    recordUploadResults(world.prisma, batchId, {
      content,
      fileSha256: fileSha256(content),
      successText,
    });

  it("records each row's words, and a status only against the success text a person gave", async () => {
    const { batchId, resultFile, statuses } = await uploadedBatch();
    const file = resultFile("Imported", '"Failed: ""click"" not found, see row"');
    const blind = await record(batchId, file);
    expect(blind.items.map((i) => i.status)).toEqual(["submitted", "submitted"]);
    const answer = await record(batchId, file, "Imported");
    expect(answer.unanswered).toBe(0);
    const stored = (await statuses()) ?? [];
    expect(stored.map((s) => [s.status, s.upload.resultText]).sort()).toEqual([
      ["applied", "Imported"],
      ["rejected", 'Failed: "click" not found, see row'],
    ]);
    expect(stored[0]?.upload.source).toBe("result_file");
  });

  it("leaves a row the file says nothing about submitted", async () => {
    const { batchId, resultFile, statuses } = await uploadedBatch();
    expect((await record(batchId, resultFile("Imported"), "Imported")).unanswered).toBe(1);
    expect((await statuses())?.map((s) => s.status).sort()).toEqual(["applied", "submitted"]);
    // An empty cell is no answer either.
    await record(batchId, resultFile("Imported", ""), "Imported");
    expect((await statuses())?.map((s) => s.status).sort()).toEqual(["applied", "submitted"]);
  });

  it("changes nothing for another batch's row, a duplicate, or a file without results", async () => {
    const { batchId, resultFile, statuses } = await uploadedBatch();
    const good = resultFile("Imported", "Imported");
    const stranger = `${good}\r\nnot-ours,synthetic_mql,x,RETRACT,,,Imported`;
    await expect(record(batchId, stranger, "Imported")).rejects.toThrow(/isn't in this batch/);
    const twice = `${good}\r\n${good.split("\r\n")[1]}`;
    await expect(record(batchId, twice, "Imported")).rejects.toThrow(/two rows/);
    await expect(record(batchId, "General error: bad file\n", "Imported")).rejects.toThrow(
      /first line is: General error/,
    );
    expect((await statuses())?.map((s) => s.status)).toEqual(["submitted", "submitted"]);
  });

  it("takes one row's outcome from a person, with what they saw", async () => {
    const { batchId, statuses, events } = await uploadedBatch();
    const event = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { eventId: events[0] },
    });
    await recordUploadStatus(world.prisma, batchId, {
      conversionEventId: event.id,
      status: "rejected",
      note: "the Uploads page showed an error for someone@example.com",
    });
    const stored = (await statuses()) ?? [];
    expect(stored.map((s) => s.status).sort()).toEqual(["rejected", "submitted"]);
    expect(JSON.stringify(stored)).not.toContain("someone@example.com");
  });
});

describe("retractions", () => {
  it("marks a recorded original prepared, then submitted when a person records the upload", async () => {
    const { leadId } = await delivered();
    await approvedProposal(leadId);
    later(25);
    const result = await prepare({ utcOffset: "-0500" });
    const google = result.batches.find((b) => b.destination === "google");
    expect(google?.items).toMatchObject([{ status: "prepared", inFile: true }]);
    await expect(exportBatch(world.prisma, google?.id as string)).rejects.toThrow(/isn't approved/);
    await expect(recordUpload(world.prisma, google?.id as string)).rejects.toThrow();
    await approve(google?.id as string);
    expect(await readFile(google?.filePath as string, "utf8")).toContain(
      "2026-11-30 07:30:00-0500",
    );
    expect(await recordUpload(world.prisma, google?.id as string, world.clock.now)).toEqual({
      submitted: 1,
      quarantined: 0,
    });
  });

  it("quarantines anything past 54 days, and a row that ran out before its upload", async () => {
    const { leadId } = await delivered();
    const second = await delivered({ seed: 7 });
    await approvedProposal(leadId);
    later(53 * 24);
    const inTime = await prepare();
    const batch = inTime.batches.find((b) => b.destination === "google")?.id as string;
    await approve(batch);
    later(48);
    expect(await recordUpload(world.prisma, batch, world.clock.now)).toEqual({
      submitted: 0,
      quarantined: 1,
    });
    await approvedProposal(second.leadId);
    const late = await prepare();
    expect(late.batches.find((b) => b.destination === "google")).toMatchObject({
      filePath: null,
      items: [{ status: "quarantined_outside_window", inFile: false }],
    });
  });

  it("writes no row for an original that never left, and withholds it from then on", async () => {
    const contact = world.seededContact((l) => l.vertical === "b2b_saas");
    const job = await world.change({ objectId: contact.id, value: "marketingqualifiedlead" });
    const waiting = await world.run("google", job, { google: undefined });
    const { leadId } = await world.prisma.conversionEvent.findUniqueOrThrow({
      where: { id: waiting.conversionEventId },
    });
    await approvedProposal(leadId);
    const result = await prepare();
    expect(result.batches).toMatchObject([
      {
        destination: "google",
        filePath: null,
        items: [{ status: "cannot_adjust_original_not_recorded", inFile: false }],
      },
    ]);
    // The job that was waiting for credentials comes due: nothing is sent.
    expect(await world.runNext()).toMatchObject({ reason: "lead_retracted" });
    expect(world.google.ingests).toEqual([]);
  });

  it("does nothing without evidence, for a duplicate, or once the label is changed again", async () => {
    const bare = await delivered();
    const duplicate = await delivered({ seed: 7 });
    const withdrawn = await delivered({ seed: 8 });
    await approvedProposal(bare.leadId, { evidence: false });
    await approvedProposal(duplicate.leadId, { disposition: "duplicate" });
    await approvedProposal(withdrawn.leadId);
    later(25);
    await world.change({
      objectId: withdrawn.contact.id,
      property: "triage_disposition",
      value: "qualified",
      source: "CRM_UI",
    });
    const result = await prepare();
    expect(
      Object.fromEntries(result.decisions.map((d) => [d.leadId, [d.action, d.reason]])),
    ).toEqual({
      [bare.leadId]: ["hold", "no evidence attached"],
      [duplicate.leadId]: ["investigate", expect.any(String)],
      [withdrawn.leadId]: ["hold", expect.any(String)],
    });
    expect(result.batches).toEqual([]);
  });

  it("takes an operator's confirmation with evidence, and a privacy deletion clears the note", async () => {
    const { leadId, contact } = await delivered();
    later(25);
    const result = await prepare({
      manual: { leadId, disposition: "test", evidence: "QA ticket 12", confirmedBy: "an operator" },
    });
    const id = result.batches.find((b) => b.destination === "google")?.id as string;
    const note = async () =>
      itemRecord((await loadBatch(world.prisma, id))?.items[0]?.result).confirmation.note;
    expect(await note()).toBe("QA ticket 12");
    await world.prisma.$transaction((tx) => purgeLeadPii(tx, world.portalId, contact.id));
    expect(await note()).toBeUndefined();
  });

  it("approves only what was shown", async () => {
    const { leadId } = await delivered();
    await approvedProposal(leadId);
    later(25);
    const id = (await prepare()).batches.find((b) => b.destination === "google")?.id as string;
    const shown = batchFingerprint((await loadBatch(world.prisma, id)) as never);
    await world.prisma.correctionItem.updateMany({
      where: { batchId: id },
      data: { status: "quarantined_outside_window" },
    });
    expect(
      await decideBatch(world.prisma, id, { approved: true, approver: "a", fingerprint: shown }),
    ).toBe("changed");
  });
});

describe("restatements", () => {
  const refund = (leadId: string, conversionEventId: string, total: number) =>
    prepare({
      manual: {
        leadId,
        conversionEventId,
        restatedTotal: total,
        disposition: "partial_refund",
        evidence: "credit note 7",
        confirmedBy: "an operator",
      },
    });

  it("restates the total under the original ID, time and destination, only once accepted", async () => {
    const original = await delivered({ answer: "PROCESSING", stage: "salesqualifiedlead" });
    const { leadId, event } = original;
    later(25);
    // Google hasn't said yet: wait, make nothing.
    const early = await refund(leadId, event.id, 300);
    expect(early.batches.map((b) => b.path)).toEqual(["not_correctable"]);
    expect(early.waiting[0]?.why).toContain("hasn't answered");
    // The fake's request now ends in SUCCESS.
    world.google.failNext("/v1/requestStatus:retrieve", {
      status: 200,
      body: { requestStatusPerDestination: [{ requestStatus: "SUCCESS" }] },
    });
    await world.runNext();

    const result = await refund(leadId, event.id, 300);
    expect(result.batches).toMatchObject([
      { destination: "google", path: "data_manager", items: [{ status: "prepared" }] },
    ]);
    const id = result.batches[0]?.id as string;
    await expect(submitRestatements(restateDeps(), id)).rejects.toThrow(/isn't approved/);
    await approve(id);
    const before = world.google.ingests.length;
    expect(await submitRestatements(restateDeps(), id)).toMatchObject([{ status: "submitted" }]);
    const [first, validate, ingest] = [
      world.google.ingests[1],
      world.google.ingests[before],
      world.google.ingests[before + 1],
    ];
    expect([validate?.validateOnly, ingest?.validateOnly]).toEqual([true, false]);
    // The same event, except the value.
    expect(ingest?.body.events?.[0]).toEqual({
      ...first?.body.events?.[0],
      conversionValue: 300,
    });
    expect(ingest?.body.destinations).toEqual(first?.body.destinations);
    expect(await submitRestatements(restateDeps(), id)).toEqual([]);
    expect(await checkRestatements(restateDeps(), id)).toMatchObject([
      { status: "applied", why: "SUCCESS" },
    ]);
    const batch = await loadBatch(world.prisma, id);
    expect(batch?.submittedAt).not.toBeNull();
    expect(JSON.stringify(batch?.items[0]?.result)).not.toMatch(/synthetic-gclid|2222222222/);
    // The delivery ledger still says what was first delivered.
    expect((await world.rows(event.id)).status[0]).toMatchObject({ state: "accepted" });
    // The same total again makes nothing.
    expect((await refund(leadId, event.id, 300)).batches).toEqual([]);
  });

  it("never restates an original Google refused: it would create a conversion", async () => {
    const { leadId, event } = await delivered({ answer: "FAILED" });
    later(25);
    const result = await refund(leadId, event.id, 100);
    const google = result.batches.find((b) => b.destination === "google");
    expect(google?.items).toMatchObject([{ status: "cannot_adjust_original_not_recorded" }]);
    await approve(google?.id as string);
    const before = world.google.ingests.length;
    expect(await submitRestatements(restateDeps(), google?.id as string)).toEqual([]);
    expect(world.google.ingests).toHaveLength(before);
  });

  it("calls an unanswered restatement unknown, and sends the same one again", async () => {
    const { leadId, event } = await delivered();
    later(25);
    const id = (await refund(leadId, event.id, 100)).batches.find((b) => b.destination === "google")
      ?.id as string;
    await approve(id);
    // Another action ID is configured now: nothing is sent.
    const moved = {
      ...restateDeps().google,
      conversionActionIds: new Map([["synthetic_mql", "999"]]),
    };
    expect(await submitRestatements({ ...restateDeps(), google: moved }, id)).toMatchObject([
      { status: "prepared", why: expect.stringContaining("destination") },
    ]);
    world.google.failNext("/v1/events:ingest", { status: 200, body: {} });
    world.google.failNext("/v1/events:ingest", "hang");
    expect(await submitRestatements(restateDeps(), id)).toMatchObject([{ status: "unknown" }]);
    expect(await submitRestatements(restateDeps(), id)).toMatchObject([{ status: "submitted" }]);
    const ids = world.google.ingests.map((i) => i.body.events?.[0]?.transactionId);
    expect(new Set(ids)).toEqual(new Set([event.eventId]));
  });

  it("refuses a total that isn't a partial refund", async () => {
    const { leadId, event } = await delivered();
    later(25);
    for (const total of [0, 260, 500]) {
      const result = await refund(leadId, event.id, total);
      expect(result.batches).toEqual([]);
      expect(result.skipped[0]?.why).toContain("new total");
    }
  });
});

describe("the upload file", () => {
  it("writes each instant with its offset, and the same rows as the same bytes", () => {
    const instant = new Date("2026-11-30T23:30:00Z");
    expect(formatAdjustmentTime(instant, "+0530")).toBe("2026-12-01 05:00:00+0530");
    expect(() => formatAdjustmentTime(instant, "PST")).toThrow(/offset/);
    const rows = ["b", "a"].map((orderId) => ({
      orderId,
      conversionName: 'say "hi", twice',
      adjustmentTime: "2026-12-01 05:00:00+0530",
    }));
    const text = renderRetractionFile(rows);
    expect(text).toBe(renderRetractionFile([...rows].reverse()));
    expect(text.split("\n")[1]).toBe('a,"say ""hi"", twice",2026-12-01 05:00:00+0530,RETRACT,,');
  });
});

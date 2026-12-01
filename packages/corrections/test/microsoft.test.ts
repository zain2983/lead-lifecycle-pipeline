import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startWorld, type World } from "../../destinations/delivery/test/helpers.ts";
import { submitMicrosoftAdjustments } from "../src/microsoft.ts";
import { prepareCorrections } from "../src/prepare.ts";
import { batchFingerprint, decideBatch, loadBatch } from "../src/review.ts";

/** Microsoft retractions and restatements, and TikTok's honest "not correctable" (ADR 0016). Fakes only. */
let world: World;
let outDir: string;
beforeEach(async () => {
  world = await startWorld({ moreDestinations: true });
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
const deps = () => ({
  prisma: world.prisma,
  microsoft: world.deps.microsoft as NonNullable<typeof world.deps.microsoft>,
  clientFor: world.deps.clientFor,
  now: () => world.clock.now,
});

/** One synthetic CRM conversion, delivered to the Microsoft fake. */
async function delivered() {
  const contact = world.seededContact(
    (l) => l.vertical === "b2b_saas",
    { click_msclkid: `synthetic-msclkid-${randomUUID()}` },
    42,
  );
  const job = await world.change({ objectId: contact.id, value: "salesqualifiedlead" });
  const sent = await world.run("microsoft", job);
  const event = await world.prisma.conversionEvent.findUniqueOrThrow({
    where: { id: sent.conversionEventId },
  });
  return { job, event, leadId: event.leadId };
}

const prepare = (leadId: string, disposition: string, more: object = {}) =>
  prepareCorrections(world.prisma, {
    outDir,
    portalId: world.portalId,
    now: () => world.clock.now,
    manual: { leadId, disposition, evidence: "ticket 7", confirmedBy: "an operator", ...more },
  });
const approve = async (id: string) => {
  const batch = await loadBatch(world.prisma, id);
  return decideBatch(
    world.prisma,
    id,
    {
      approved: true,
      approver: "an operator",
      fingerprint: batchFingerprint(batch as NonNullable<typeof batch>),
    },
    world.clock.now,
  );
};
const microsoftBatch = (result: Awaited<ReturnType<typeof prepare>>) =>
  result.batches.find((b) => b.destination === "microsoft");

describe("a Microsoft retraction", () => {
  it("waits 24 hours, is approved, and is sent under the original click, goal and time", async () => {
    const { event, leadId } = await delivered();
    const early = await prepare(leadId, "spam");
    expect(microsoftBatch(early)).toBeUndefined();
    expect(early.waiting.map((w) => w.why).join()).toContain("reached Microsoft");

    later(25);
    const result = await prepare(leadId, "spam");
    expect(microsoftBatch(result)).toMatchObject({
      path: "microsoft_api",
      filePath: null,
      items: [{ conversionEventId: event.id, status: "prepared" }],
    });
    const id = microsoftBatch(result)?.id as string;
    await expect(submitMicrosoftAdjustments(deps(), id)).rejects.toThrow(/isn't approved/);
    expect(await approve(id)).toBe("decided");
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([{ status: "submitted" }]);
    const original = world.microsoft.requests[0]?.rows[0];
    expect(world.microsoft.adjustments).toEqual([
      {
        AdjustmentType: "Retract",
        MicrosoftClickId: original?.MicrosoftClickId,
        ConversionName: original?.ConversionName,
        ConversionTime: original?.ConversionTime,
        AdjustmentTime: expect.any(String),
      },
    ]);
    const batch = await loadBatch(world.prisma, id);
    expect(batch?.submittedAt).not.toBeNull();
    expect(JSON.stringify(batch?.items[0]?.result)).not.toMatch(/synthetic-msclkid-|4444444444/);
    // Submitted once; preparing again makes nothing.
    expect(await submitMicrosoftAdjustments(deps(), id)).toEqual([]);
    expect(microsoftBatch(await prepare(leadId, "spam"))).toBeUndefined();
  });

  it("is unknown after no answer, and the same adjustment may be sent again", async () => {
    const { leadId } = await delivered();
    later(25);
    const id = microsoftBatch(await prepare(leadId, "spam"))?.id as string;
    await approve(id);
    world.microsoft.failNext("hang");
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([{ status: "unknown" }]);
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([{ status: "submitted" }]);
    expect(world.microsoft.requests.at(-1)?.rows).toEqual(world.microsoft.requests.at(-2)?.rows);
  });

  it("keeps Microsoft's refusal", async () => {
    const { leadId } = await delivered();
    later(25);
    const id = microsoftBatch(await prepare(leadId, "spam"))?.id as string;
    await approve(id);
    world.microsoft.failNext({
      status: 200,
      body: {
        PartialErrors: [{ Code: 5627, ErrorCode: "OfflineConversionRestateRetractNotSupported" }],
      },
    });
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([
      { status: "rejected", why: expect.stringContaining("config: HTTP 200, 5627") },
    ]);
  });

  it("says a refused original has nothing to adjust", async () => {
    world.microsoft.failNext({
      status: 200,
      body: {
        PartialErrors: [{ Code: 5604, ErrorCode: "OfflineConversionMicrosoftClickIdInvalid" }],
      },
    });
    const { leadId } = await delivered();
    later(25);
    expect(microsoftBatch(await prepare(leadId, "spam"))?.items).toMatchObject([
      { status: "cannot_adjust_original_not_recorded" },
    ]);
  });

  it("quarantines anything past 90 days", async () => {
    const { leadId } = await delivered();
    later(91 * 24);
    expect(microsoftBatch(await prepare(leadId, "spam"))?.items).toMatchObject([
      { status: "quarantined_outside_window" },
    ]);
  });
});

describe("a Microsoft restatement", () => {
  it("sends the new total, and only with consent at send time", async () => {
    const { event, leadId } = await delivered();
    later(25);
    const result = await prepare(leadId, "partial_refund", {
      conversionEventId: event.id,
      restatedTotal: 300,
    });
    const id = microsoftBatch(result)?.id as string;
    await approve(id);
    const consent = (adUserData: "granted" | "denied") =>
      world.prisma.consentRecord.create({
        data: {
          leadId,
          adStorage: adUserData,
          analyticsStorage: adUserData,
          adUserData,
          adPersonalization: adUserData,
          gpc: false,
          source: "form",
          recordedAt: world.clock.now,
        },
      });
    await consent("denied");
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([
      { status: "prepared", why: "consent is denied now" },
    ]);
    expect(world.microsoft.adjustments).toEqual([]);
    later(1);
    await consent("granted");
    expect(await submitMicrosoftAdjustments(deps(), id)).toMatchObject([{ status: "submitted" }]);
    expect(world.microsoft.adjustments).toMatchObject([
      { AdjustmentType: "Restate", AdjustmentValue: 300, AdjustmentCurrencyCode: "USD" },
    ]);
  });

  it("is held when the configured account isn't the one the original went to", async () => {
    const { leadId } = await delivered();
    later(25);
    const id = microsoftBatch(await prepare(leadId, "spam"))?.id as string;
    await approve(id);
    const other = { ...deps(), microsoft: { ...deps().microsoft, customerAccountId: "9999" } };
    expect(await submitMicrosoftAdjustments(other, id)).toMatchObject([
      { status: "prepared", why: expect.stringContaining("isn't provably") },
    ]);
    expect(world.microsoft.adjustments).toEqual([]);
  });
});

describe("TikTok", () => {
  it("records a sent event as not correctable: nothing to approve or send", async () => {
    const { event, leadId } = await delivered();
    // As the ledger holds a website lead that TikTok accepted.
    await world.prisma.deliveryStatus.create({
      data: { conversionEventId: event.id, destination: "tiktok", state: "accepted" },
    });
    const result = await prepare(leadId, "spam");
    const tiktok = result.batches.find((b) => b.destination === "tiktok");
    expect(tiktok).toMatchObject({
      path: "not_correctable",
      items: [{ status: "not_correctable", why: expect.stringContaining("TikTok") }],
    });
    expect(await approve(tiktok?.id as string)).toBe("nothing_to_decide");
    expect(world.tiktok.requests).toEqual([]);
  });
});

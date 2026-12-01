import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isRetryable, platformEventName } from "@repo/core";
import { getConversionContact } from "@repo/crm-hubspot";
import type { Prisma, PrismaClient } from "@repo/db";
import { type DeliveryDeps, destinationRef, type GoogleDelivery, leadFacts } from "@repo/delivery";
import {
  describeOutcome,
  GoogleAuthError,
  redactIngestRequest,
  scrubGoogleResponse,
} from "@repo/dest-google-datamanager";
import { ADJUSTMENT_WINDOW_MS, adjustmentFileName, fileSha256 } from "./adjustment-file.ts";
import { batchFile, itemRecord, loadBatch } from "./review.ts";

/** What can happen to an approved batch: its file written out and uploaded by a person, or restated. */

/** Write an approved batch's upload file again from its items, and check it is the one that was named. */
export async function exportBatch(
  prisma: PrismaClient,
  batchId: string,
  outDir?: string,
): Promise<{ filePath: string; sha256: string; rows: number }> {
  const batch = await loadBatch(prisma, batchId);
  if (!batch) throw new Error("no such batch");
  if (batch.decision !== "approved") throw new Error("the batch isn't approved");
  const content = batchFile(batch);
  if (content === null || !batch.filePath) throw new Error("this batch has no upload file");
  const name = adjustmentFileName(batch.ruleVersion, batch.id, content);
  if (name !== basename(batch.filePath)) {
    throw new Error("the items no longer give the file that was prepared: prepare a new batch");
  }
  const filePath = join(outDir ?? dirname(batch.filePath), name);
  await writeFile(filePath, content, "utf8");
  return { filePath, sha256: fileSha256(content), rows: content.trimEnd().split("\n").length - 1 };
}

/**
 * Record that a person uploaded an approved file. A row whose 54 days ran out before the upload is
 * quarantined instead of counted as submitted. What Google then did with a row comes back separately (`upload-results.ts`).
 */
export async function recordUpload(
  prisma: PrismaClient,
  batchId: string,
  now: Date = new Date(),
): Promise<{ submitted: number; quarantined: number }> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.correctionBatch.updateMany({
      where: { id: batchId, path: "ui_file", decision: "approved", submittedAt: null },
      data: { submittedAt: now },
    });
    if (count !== 1) throw new Error("only an approved upload batch, once");
    const items = await tx.correctionItem.findMany({ where: { batchId, status: "prepared" } });
    const late = items.filter((item) => new Date(itemRecord(item.result).deadline) < now);
    await tx.correctionItem.updateMany({
      where: { id: { in: late.map((item) => item.id) } },
      data: { status: "quarantined_outside_window" },
    });
    const { count: submitted } = await tx.correctionItem.updateMany({
      where: { batchId, status: "prepared" },
      data: { status: "submitted" },
    });
    return { submitted, quarantined: late.length };
  });
}

export interface RestateDeps {
  prisma: PrismaClient;
  google: GoogleDelivery;
  clientFor: DeliveryDeps["clientFor"];
  now?: () => Date;
}

export interface RestateItem {
  itemId: string;
  status: string;
  why?: string;
}

/**
 * Send an approved restatement batch through `events:ingest`: the original `transactionId`, destination and
 * identifiers, and the corrected **total** (https://developers.google.com/data-manager/api/devguides/events/google-ads/conversion-adjustments:
 * an unknown `transactionId` would create a new conversion). Everything is checked again at send time. An
 * unanswered send is `unknown`, and sending it again is the same adjustment.
 */
export async function submitRestatements(
  deps: RestateDeps,
  batchId: string,
): Promise<RestateItem[]> {
  const { prisma, google } = deps;
  const now = deps.now ?? (() => new Date());
  const batch = await loadBatch(prisma, batchId);
  if (!batch) throw new Error("no such batch");
  if (batch.path !== "data_manager") throw new Error("not a restatement batch");
  if (batch.decision !== "approved") throw new Error("the batch isn't approved");
  const results: RestateItem[] = [];

  for (const item of batch.items) {
    if (item.status !== "prepared" && item.status !== "unknown") continue;
    const record = itemRecord(item.result);
    const event = await prisma.conversionEvent.findUniqueOrThrow({
      where: { id: item.conversionEventId },
      include: {
        lead: { include: { site: true } },
        deliveryStatuses: { where: { destination: "google" } },
        deliveryAttempts: { where: { destination: "google", mode: "ingest" } },
        correctionItems: {
          where: { kind: "retract", batch: { NOT: { decision: "rejected" } } },
        },
      },
    });
    const { lead } = event;
    const settle = async (status: string, why: string) => {
      await prisma.correctionItem.update({
        where: { id: item.id },
        data: {
          status,
          result: { ...record, why } as unknown as Prisma.InputJsonValue,
        },
      });
      results.push({ itemId: item.id, status, why });
    };
    /** Nothing is sent and the item waits as it is. */
    const hold = (why: string) => results.push({ itemId: item.id, status: item.status, why });

    const status = event.deliveryStatuses[0]?.state ?? "not_routed";
    if (status !== "accepted") {
      await settle(
        "cannot_adjust_original_not_recorded",
        `the ledger now shows the original as ${status}`,
      );
      continue;
    }
    if (event.correctionItems.length > 0) {
      hold("a retraction of this event is prepared");
      continue;
    }
    if (now().getTime() - event.eventTime.getTime() > ADJUSTMENT_WINDOW_MS) {
      await settle("quarantined_outside_window", "past the 54 days before it was sent");
      continue;
    }
    if (lead.piiPurgedAt || !lead.site) {
      hold(lead.piiPurgedAt ? "privacy_deleted" : "the lead has no site");
      continue;
    }
    const name = platformEventName("google", event.action, lead.site.sensitive);
    const conversionActionId = google.conversionActionIds.get(name);
    const destination = {
      loginAccountId: google.loginAccountId,
      operatingAccountId: google.operatingAccountId,
      conversionActionId: conversionActionId ?? "",
    };
    const sentTo = (event.deliveryAttempts.at(-1)?.requestRedacted ?? {}) as {
      destinationRef?: string;
    };
    if (!conversionActionId || sentTo.destinationRef !== destinationRef(destination)) {
      hold("the configured destination isn't provably the one the original went to");
      continue;
    }
    const contact =
      lead.hubspotPortalId && lead.hubspotContactId
        ? await getConversionContact(deps.clientFor(lead.hubspotPortalId), lead.hubspotContactId)
        : null;
    const facts = await leadFacts(prisma, lead, contact, now());
    if (facts.consent.adUserData !== "granted") {
      hold(`consent is ${facts.consent.adUserData} now`);
      continue;
    }
    // One sender: the row must still be as it was read. A process that dies now leaves it `unknown`.
    const claim = await prisma.correctionItem.updateMany({
      where: { id: item.id, status: item.status, updatedAt: item.updatedAt },
      data: { status: "unknown", updatedAt: now() },
    });
    if (claim.count !== 1) {
      hold("another process is sending it");
      continue;
    }
    const conversion = {
      eventId: event.eventId,
      // The original time, unchanged.
      eventTime: event.eventTime,
      value: Number(item.restatedValue),
      clickIds: facts.clickIds,
      consent: {
        adUserData: facts.consent.adUserData,
        adPersonalization: facts.consent.gpc
          ? ("denied" as const)
          : facts.consent.adPersonalization,
      },
    };
    const send = async (validateOnly: boolean) => {
      try {
        return await google.client.ingest(destination, [conversion], { validateOnly });
      } catch (error) {
        if (!(error instanceof GoogleAuthError)) throw error;
        return { status: "no_token" as const, reason: error.message };
      }
    };
    let outcome = await send(true);
    const validating = outcome.status !== "validated";
    if (!validating) outcome = await send(false);
    if (outcome.status === "no_token") {
      await settle("prepared", `nothing was sent: ${outcome.reason}`);
      continue;
    }
    if (outcome.status === "invalid") {
      await settle("rejected", `local_validation: ${outcome.problems[0]?.problem}`);
      continue;
    }
    if (outcome.status === "validated") throw new Error("an ingest can't answer 'validated'");
    const platform = {
      mode: validating ? "validate_only" : "ingest",
      sentAt: now().toISOString(),
      httpStatus: outcome.httpStatus,
      request: redactIngestRequest(outcome.request),
      response: scrubGoogleResponse(outcome.response, outcome.request),
      ...(outcome.status === "processing" ? { requestId: outcome.requestId } : {}),
      ...("errorClass" in outcome ? { errorClass: outcome.errorClass } : {}),
    };
    const next =
      outcome.status === "processing"
        ? { status: "submitted", why: "accepted for processing; its status is asked" }
        : outcome.status === "rejected" && isRetryable(outcome.errorClass)
          ? // Refused unprocessed, for now only: it can be submitted again.
            { status: "prepared", why: `${outcome.errorClass}: ${outcome.reason}` }
          : outcome.status === "rejected"
            ? { status: "rejected", why: `${outcome.errorClass}: ${outcome.reason}` }
            : validating
              ? // Nothing is ingested by a validation.
                { status: "prepared", why: `validate_only unanswered: ${outcome.reason}` }
              : { status: "unknown", why: outcome.reason };
    await prisma.$transaction([
      prisma.correctionItem.update({
        where: { id: item.id },
        data: {
          status: next.status,
          result: { ...record, why: next.why, platform } as unknown as Prisma.InputJsonValue,
        },
      }),
      ...(validating
        ? []
        : [
            prisma.correctionBatch.updateMany({
              where: { id: batchId, submittedAt: null },
              data: { submittedAt: now() },
            }),
          ]),
    ]);
    results.push({ itemId: item.id, status: next.status, why: next.why });
  }
  return results;
}

/** Ask Google what became of each submitted restatement, and keep the answer as it came. */
export async function checkRestatements(
  deps: Pick<RestateDeps, "prisma" | "google" | "now">,
  batchId: string,
): Promise<RestateItem[]> {
  const { prisma, google } = deps;
  const now = deps.now ?? (() => new Date());
  const items = await prisma.correctionItem.findMany({
    where: { batchId, status: "submitted", batch: { path: "data_manager" } },
  });
  const results: RestateItem[] = [];
  for (const item of items) {
    const record = itemRecord(item.result);
    const platform = record.platform as { requestId?: string } | undefined;
    if (!platform?.requestId) continue;
    const answer = await google.client.retrieveStatus(platform.requestId);
    const outcome = answer.status === "answered" ? answer.outcome : null;
    const status =
      outcome?.state === "accepted"
        ? "applied"
        : outcome?.state === "rejected" || outcome?.state === "partial"
          ? "rejected"
          : "submitted";
    const why = outcome ? describeOutcome(outcome) : "no status answer";
    await prisma.correctionItem.update({
      where: { id: item.id },
      data: {
        status,
        result: {
          ...record,
          why,
          platform: {
            ...platform,
            check: {
              checkedAt: now().toISOString(),
              httpStatus: answer.httpStatus,
              response: scrubGoogleResponse(answer.response),
            },
          },
        } as unknown as Prisma.InputJsonValue,
      },
    });
    results.push({ itemId: item.id, status, why });
  }
  return results;
}

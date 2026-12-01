import { isRetryable } from "@repo/core";
import { getConversionContact } from "@repo/crm-hubspot";
import type { Prisma, PrismaClient } from "@repo/db";
import {
  type DeliveryDeps,
  leadFacts,
  type MicrosoftDelivery,
  microsoftDestinationRef,
} from "@repo/delivery";
import {
  buildAdjustmentRequest,
  MICROSOFT_MAX_AGE_MS,
  MicrosoftAuthError,
  microsoftGoalName,
  redactMicrosoftRequest,
  scrubMicrosoftResponse,
} from "@repo/dest-microsoft-ads";
import { itemRecord, loadBatch } from "./review.ts";
import type { RestateItem } from "./submit.ts";

export interface MicrosoftAdjustDeps {
  prisma: PrismaClient;
  microsoft: MicrosoftDelivery;
  clientFor: DeliveryDeps["clientFor"];
  now?: () => Date;
}

/**
 * Send an approved Microsoft batch through `ApplyOfflineConversionAdjustments` (ADR 0016): the original click
 * ID, goal name and conversion time, with `Retract`, or `Restate` and the new total. Everything is checked
 * again at send time. An answer without errors leaves the item `submitted`, never `applied`: the API doesn't
 * say it found the conversion. An unanswered send is `unknown` and may be submitted again.
 */
export async function submitMicrosoftAdjustments(
  deps: MicrosoftAdjustDeps,
  batchId: string,
): Promise<RestateItem[]> {
  const { prisma, microsoft } = deps;
  const now = deps.now ?? (() => new Date());
  const batch = await loadBatch(prisma, batchId);
  if (!batch) throw new Error("no such batch");
  if (batch.path !== "microsoft_api") throw new Error("not a Microsoft adjustment batch");
  if (batch.decision !== "approved") throw new Error("the batch isn't approved");
  const results: RestateItem[] = [];

  for (const item of batch.items) {
    if (item.status !== "prepared" && item.status !== "unknown") continue;
    const record = itemRecord(item.result);
    const event = await prisma.conversionEvent.findUniqueOrThrow({
      where: { id: item.conversionEventId },
      include: {
        lead: { include: { site: true } },
        deliveryStatuses: { where: { destination: "microsoft" } },
        deliveryAttempts: {
          where: { destination: "microsoft", mode: "ingest" },
          orderBy: { id: "asc" },
        },
        correctionItems: {
          where: { kind: "retract", batch: { NOT: { decision: "rejected" } } },
        },
      },
    });
    const { lead } = event;
    const settle = async (status: string, why: string) => {
      await prisma.correctionItem.update({
        where: { id: item.id },
        data: { status, result: { ...record, why } as unknown as Prisma.InputJsonValue },
      });
      results.push({ itemId: item.id, status, why });
    };
    /** Nothing is sent and the item waits as it is. */
    const hold = (why: string) => results.push({ itemId: item.id, status: item.status, why });

    const state = event.deliveryStatuses[0]?.state ?? "not_routed";
    if (state !== "accepted" && state !== "duplicate") {
      await settle(
        "cannot_adjust_original_not_recorded",
        `the ledger now shows the original as ${state}`,
      );
      continue;
    }
    if (item.kind === "restate" && event.correctionItems.length > 0) {
      hold("a retraction of this event is prepared");
      continue;
    }
    if (now().getTime() - event.eventTime.getTime() > MICROSOFT_MAX_AGE_MS) {
      await settle("quarantined_outside_window", "past the 90 days before it was sent");
      continue;
    }
    if (lead.piiPurgedAt || !lead.site) {
      hold(lead.piiPurgedAt ? "privacy_deleted" : "the lead has no site");
      continue;
    }
    const goal = microsoftGoalName(event.action, lead.site.sensitive);
    const sentTo = (event.deliveryAttempts.at(-1)?.requestRedacted ?? {}) as {
      destinationRef?: string;
    };
    if (sentTo.destinationRef !== microsoftDestinationRef(microsoft.customerAccountId, goal)) {
      hold("the configured destination isn't provably the one the original went to");
      continue;
    }
    const contact =
      lead.hubspotPortalId && lead.hubspotContactId
        ? await getConversionContact(deps.clientFor(lead.hubspotPortalId), lead.hubspotContactId)
        : null;
    const facts = await leadFacts(prisma, lead, contact, now());
    // A retraction removes data, so it doesn't wait for consent; a restatement sends a new value.
    if (item.kind === "restate" && facts.consent.adUserData !== "granted") {
      hold(`consent is ${facts.consent.adUserData} now`);
      continue;
    }
    // When it was confirmed; a confirmation older than the conversion can't date its adjustment.
    const confirmed = new Date(record.confirmation.at);
    const built = buildAdjustmentRequest(
      {
        action: event.action,
        sensitive: lead.site.sensitive,
        // The original time, unchanged.
        eventTime: event.eventTime,
        msclkid: facts.clickIds.msclkid,
        adjustmentTime: confirmed > event.eventTime ? confirmed : now(),
        ...(item.kind === "restate"
          ? { type: "restate" as const, total: Number(item.restatedValue) }
          : { type: "retract" as const }),
      },
      now(),
    );
    if (!built.ok) {
      await settle("rejected", `local_validation: ${built.problems[0]}`);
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
    let outcome: Awaited<ReturnType<typeof microsoft.client.adjust>>;
    try {
      outcome = await microsoft.client.adjust(built.request);
    } catch (error) {
      if (!(error instanceof MicrosoftAuthError)) throw error;
      // No access token, so the request never left: the item is as it was.
      await settle(item.status, `nothing was sent: ${error.message}`);
      continue;
    }
    if (outcome.status === "invalid") {
      await settle("rejected", `local_validation: ${outcome.problems[0]}`);
      continue;
    }
    const platform = {
      sentAt: now().toISOString(),
      httpStatus: outcome.httpStatus,
      request: redactMicrosoftRequest(outcome.request),
      response: scrubMicrosoftResponse(outcome.response, outcome.request),
      ...("errorClass" in outcome ? { errorClass: outcome.errorClass } : {}),
    };
    const next =
      outcome.status === "accepted"
        ? { status: "submitted", why: "taken by the API; whether it matched isn't answered" }
        : outcome.status === "unknown"
          ? { status: "unknown", why: outcome.reason }
          : {
              // Refused for now only: it can be submitted again.
              status: isRetryable(outcome.errorClass) ? "prepared" : "rejected",
              why: `${outcome.errorClass}: ${outcome.reason}`,
            };
    await prisma.$transaction([
      prisma.correctionItem.update({
        where: { id: item.id },
        data: {
          status: next.status,
          result: { ...record, why: next.why, platform } as unknown as Prisma.InputJsonValue,
        },
      }),
      prisma.correctionBatch.updateMany({
        where: { id: batchId, submittedAt: null },
        data: { submittedAt: now() },
      }),
    ]);
    results.push({ itemId: item.id, status: next.status, why: next.why });
  }
  return results;
}

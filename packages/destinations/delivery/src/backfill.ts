import { AD_DESTINATIONS } from "@repo/core";
import type { PrismaClient } from "@repo/db";
import {
  CONVERSION_QUEUES,
  type ConversionCrmJobData,
  conversionJobKey,
  crmEventJobId,
  type PgBoss,
  routeCrmEvent,
} from "@repo/queue";
import { QUEUE_OF } from "./deliver.ts";
import type { DeliveryJobData } from "./jobs.ts";

/**
 * Make the conversion jobs that should exist and don't (`pnpm ops backfill`), from the database alone:
 *
 * 1. a stored stage or disposition change that led to no conversion event and has no job (changes received
 *    before delivery existed, or whose job is gone): the job the intake would have sent. A change that still
 *    has a job on a destination queue (queued before `conversion-record`) is left to it;
 * 2. a recorded conversion event with no ledger row for a destination: a `send` job.
 *
 * It decides nothing: the worker maps, routes and consults the ledger as for any job. Job IDs are
 * deterministic, so running it twice makes nothing twice. A job still on its queue in any state (a failed
 * one included: that is `ops replay`'s) is left alone. It reads HubSpot never.
 */
export interface BackfillOptions {
  /** CRM events received, and conversion events recorded, at or after this time. */
  since: Date;
  portalId?: bigint;
  /** Without it nothing changes. */
  apply?: boolean;
}

export interface BackfillItem {
  queue: string;
  source: "crm_event" | "conversion_event";
  /** `crm_event.id` or `conversion_event.id`. */
  sourceId: string;
  jobId: string;
  action: "would_send" | "sent" | "skip";
  why?: string;
}

interface Planned extends Omit<BackfillItem, "action" | "why"> {
  data: DeliveryJobData;
  singletonKey: string;
  /** Where an earlier version queued the same work. */
  alsoAt?: { queue: string; jobId: string }[];
}

async function plan(prisma: PrismaClient, options: BackfillOptions): Promise<Planned[]> {
  const { since, portalId } = options;
  const planned: Planned[] = [];
  const changes = await prisma.crmEvent.findMany({
    where: {
      receivedAt: { gte: since },
      ...(portalId === undefined ? {} : { portalId }),
      subscriptionType: { endsWith: ".propertyChange" },
      conversionEvents: { none: {} },
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });
  for (const change of changes) {
    const decision = routeCrmEvent({
      portalId: Number(change.portalId),
      objectId: Number(change.objectId),
      subscriptionType: change.subscriptionType,
      propertyName: change.propertyName ?? undefined,
      changeSource: change.changeSource ?? undefined,
      occurredAt: change.occurredAt.getTime(),
    });
    if (decision.action !== "enqueue_conversion") continue;
    const { objectType } = decision;
    const data: ConversionCrmJobData = {
      kind: "crm_change",
      crmEventId: change.id.toString(),
      dedupeKey: change.dedupeKey,
      portalId: change.portalId.toString(),
      objectType,
      objectId: change.objectId.toString(),
      ...(objectType === "contact" ? { contactId: change.objectId.toString() } : {}),
      occurredAt: change.occurredAt.toISOString(),
    };
    planned.push({
      queue: decision.queue,
      source: "crm_event",
      sourceId: change.id.toString(),
      jobId: crmEventJobId(decision.queue, change.dedupeKey),
      data,
      singletonKey: conversionJobKey(change.portalId, objectType, change.objectId),
      alsoAt: CONVERSION_QUEUES.map((queue) => ({
        queue,
        jobId: crmEventJobId(queue, change.dedupeKey),
      })),
    });
  }
  const events = await prisma.conversionEvent.findMany({
    where: {
      createdAt: { gte: since },
      ...(portalId === undefined ? {} : { lead: { hubspotPortalId: portalId } }),
    },
    include: { deliveryStatuses: { select: { destination: true } } },
    orderBy: [{ eventTime: "asc" }, { id: "asc" }],
  });
  for (const event of events) {
    const has = new Set<string>(event.deliveryStatuses.map((s) => s.destination));
    for (const destination of AD_DESTINATIONS.filter((d) => !has.has(d))) {
      const queue = QUEUE_OF[destination];
      planned.push({
        queue,
        source: "conversion_event",
        sourceId: event.id,
        jobId: crmEventJobId(queue, `backfill:${event.id}`),
        data: { kind: "send", conversionEventId: event.id },
        singletonKey: `wait:${event.id}`,
      });
    }
  }
  return planned;
}

export async function backfill(
  prisma: PrismaClient,
  boss: PgBoss,
  options: BackfillOptions,
): Promise<BackfillItem[]> {
  const items: BackfillItem[] = [];
  for (const { data, singletonKey, alsoAt = [], ...item } of await plan(prisma, options)) {
    let [existing] = await boss.findJobs(item.queue, { id: item.jobId });
    for (const { queue, jobId } of alsoAt) {
      if (existing) break;
      [existing] = await boss.findJobs(queue, { id: jobId });
    }
    if (existing) {
      items.push({ ...item, action: "skip", why: `its job is ${existing.state}` });
    } else if (!options.apply) {
      items.push({ ...item, action: "would_send" });
    } else {
      // The same ID twice makes one job, so a run beside the intake can't double it.
      const sent = await boss.send(item.queue, data, { id: item.jobId, singletonKey });
      items.push(
        sent === null
          ? { ...item, action: "skip", why: "its job appeared meanwhile" }
          : { ...item, action: "sent" },
      );
    }
  }
  return items;
}

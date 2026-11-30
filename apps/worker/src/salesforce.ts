import { deterministicJobId, logLine } from "@repo/core";
import {
  ALL_CHANGES_TOPIC,
  type ChangeBatch,
  lockSalesforceOrg,
  markReplayRefused,
  type PubSubClient,
  parseChangeEvent,
  type RecordFields,
  ReplayIdInvalidError,
  type RereadSummary,
  readReplayCursor,
  rereadPending,
  type SalesforceConfig,
  type SalesforceRecordReader,
  salesforceStage,
  saveReplayCursor,
  storeChangeEvent,
} from "@repo/crm-salesforce";
import type { Prisma, PrismaClient, SalesforceChangeEvent } from "@repo/db";
import type { SalesforceChangeJobData } from "@repo/delivery";
import { CONVERSION_QUEUES, type PgBoss, prismaTxDb } from "@repo/queue";

/**
 * The Salesforce subscription's side of the local worker (docs/adr/0014-salesforce-cdc.md): store each batch
 * of change events, queue the stage changes for the conversion queues and move the replay cursor, in one
 * transaction. Nothing starts it yet: there is no live `PubSubClient`.
 */
export interface SalesforceIntakeDeps {
  prisma: PrismaClient;
  boss: PgBoss;
  config: SalesforceConfig;
  transaction?: { timeout: number; maxWait: number };
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}

export interface IngestSummary {
  events: number;
  /** Rows added: one per record of each new change. A repeat adds none. */
  stored: number;
  /** Of those, gap, overflow and wildcard rows. */
  gaps: number;
  /** Stage changes queued, including earlier ones whose record has just been linked. */
  queued: number;
}

const defaultLog = (event: Record<string, unknown>) => console.info(logLine(event));

/** One job per conversion queue, keyed per record so its changes are handled in order. */
async function queueChange(
  tx: Prisma.TransactionClient,
  deps: SalesforceIntakeDeps,
  row: SalesforceChangeEvent,
  why: "stored" | "linked",
): Promise<void> {
  const data: SalesforceChangeJobData = { kind: "salesforce_change", changeId: row.id.toString() };
  for (const queue of CONVERSION_QUEUES) {
    await deps.boss.send(queue, data, {
      id: deterministicJobId(`${queue}:${row.dedupeKey}:${why}`),
      singletonKey: `sf:${row.orgId}:${row.recordId}`,
      db: prismaTxDb(tx),
    });
  }
}

const isStageChange = (row: SalesforceChangeEvent, config: SalesforceConfig) =>
  !row.rereadStatus &&
  salesforceStage({ ...row, fields: row.fields as RecordFields }, config) !== null;

/** Queue again the stage changes that were waiting for these records to be linked. */
async function queueWaiting(
  tx: Prisma.TransactionClient,
  deps: SalesforceIntakeDeps,
  recordIds: string[],
  except: ReadonlySet<bigint> = new Set(),
): Promise<number> {
  if (recordIds.length === 0) return 0;
  const rows = await tx.salesforceChangeEvent.findMany({
    where: { orgId: deps.config.orgId, recordId: { in: recordIds }, conversionEventId: null },
    orderBy: [{ commitTimestamp: "asc" }, { id: "asc" }],
  });
  const waiting = rows.filter((row) => !except.has(row.id) && isStageChange(row, deps.config));
  for (const row of waiting) await queueChange(tx, deps, row, "linked");
  return waiting.length;
}

/**
 * Store one batch. An event that doesn't parse throws before anything is written, so the cursor stays and the
 * subscription stalls visibly instead of losing it.
 */
export async function ingestChangeBatch(
  deps: SalesforceIntakeDeps,
  batch: ChangeBatch,
  topic: string = ALL_CHANGES_TOPIC,
): Promise<IngestSummary> {
  const { orgId } = deps.config;
  const events = batch.events.map(({ replayId, payload }) => ({
    replayId,
    event: parseChangeEvent(payload),
  }));
  // The last event stored; a keepalive carries only the stream's latest ID.
  const cursor = events.at(-1)?.replayId ?? batch.latestReplayId;
  return deps.prisma.$transaction(async (tx) => {
    await lockSalesforceOrg(tx, orgId);
    const created: SalesforceChangeEvent[] = [];
    const linked: string[] = [];
    for (const { event, replayId } of events) {
      const result = await storeChangeEvent(tx, orgId, event, replayId);
      created.push(...result.created);
      linked.push(...result.linked);
    }
    const stages = created.filter((row) => isStageChange(row, deps.config));
    for (const row of stages) await queueChange(tx, deps, row, "stored");
    // This batch's own jobs run after the commit and will see the links.
    const waiting = await queueWaiting(tx, deps, linked, new Set(created.map((row) => row.id)));
    await saveReplayCursor(tx, orgId, topic, cursor);
    return {
      events: events.length,
      stored: created.length,
      gaps: created.filter((row) => row.rereadStatus).length,
      queued: stages.length + waiting,
    };
  }, deps.transaction);
}

/**
 * Subscribe from the stored cursor (or the earliest retained event) and ingest until the stream ends. A
 * refused replay ID is recorded, said out loud, and the subscription starts again from the earliest event:
 * repeats are dropped by their dedupe key, and what left the 72-hour window is lost.
 */
export async function consumeSalesforce(
  deps: SalesforceIntakeDeps,
  client: PubSubClient,
  topic: string = ALL_CHANGES_TOPIC,
): Promise<IngestSummary & { replayRefused: boolean }> {
  const log = deps.log ?? defaultLog;
  const { orgId } = deps.config;
  const total = { events: 0, stored: 0, gaps: 0, queued: 0, replayRefused: false };
  for (;;) {
    const stored = (await readReplayCursor(deps.prisma, orgId, topic))?.replayId;
    const from = stored
      ? ({ preset: "custom", replayId: stored } as const)
      : ({ preset: "earliest" } as const);
    try {
      for await (const batch of client.subscribe({ topic, from })) {
        const summary = await ingestChangeBatch(deps, batch, topic);
        total.events += summary.events;
        total.stored += summary.stored;
        total.gaps += summary.gaps;
        total.queued += summary.queued;
        if (summary.events > 0) log({ msg: "salesforce batch", topic, ...summary });
      }
      return total;
    } catch (error) {
      // Only a stored ID can be dropped; anything else is the caller's to handle.
      if (!(error instanceof ReplayIdInvalidError) || !stored) throw error;
      await markReplayRefused(deps.prisma, orgId, topic, deps.now?.() ?? new Date());
      total.replayRefused = true;
      log({
        msg: "salesforce replay ID refused: restarting from the earliest event; changes may be lost",
        topic,
      });
    }
  }
}

/** Re-read gap records, and queue the stage changes of any record that gets linked by it. */
export function rereadSalesforceGaps(
  deps: SalesforceIntakeDeps,
  reader: SalesforceRecordReader,
): Promise<RereadSummary> {
  return rereadPending({
    prisma: deps.prisma,
    reader,
    orgId: deps.config.orgId,
    transaction: deps.transaction,
    now: deps.now,
    log: deps.log ?? defaultLog,
    onLinked: async (tx, recordIds) => void (await queueWaiting(tx, deps, recordIds)),
  });
}

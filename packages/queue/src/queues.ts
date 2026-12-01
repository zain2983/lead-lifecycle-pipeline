import type { PgBoss, Queue, QueueResult } from "pg-boss";

/**
 * Every queue the app owns, its options and its dead-letter queue (PLAN Phases 4.1 and 4.2;
 * docs/adr/0002-queue-and-db.md). This is the only place they are defined: the web intake, the local
 * worker, the sweeper and the CLIs all call `ensureQueues` with this list.
 */

/** Triage calls Sim, which only the local worker can reach, so only the local worker consumes it. */
export const TRIAGE_QUEUE = "triage";
/**
 * One stage change (or website lead) → its conversion, read from the CRM once, then a `send` job on each
 * configured destination's queue.
 */
export const CONVERSION_RECORD_QUEUE = "conversion-record";
/** Conversion delivery, one queue per destination. Defined in Phase 4, fed from Phase 10. */
export const CONVERSION_GOOGLE_QUEUE = "conversion-google";
export const CONVERSION_META_QUEUE = "conversion-meta";
export const CONVERSION_MICROSOFT_QUEUE = "conversion-microsoft";
export const CONVERSION_TIKTOK_QUEUE = "conversion-tiktok";
export const CONVERSION_QUEUES = [
  CONVERSION_GOOGLE_QUEUE,
  CONVERSION_META_QUEUE,
  CONVERSION_MICROSOFT_QUEUE,
  CONVERSION_TIKTOK_QUEUE,
] as const;
/** The web form's HubSpot upsert when the inline try fails. Defined in Phase 4, fed from Phase 9. */
export const HUBSPOT_UPSERT_QUEUE = "hubspot-upsert";

export const DEAD_LETTER_SUFFIX = "-dlq";
export const deadLetterQueueName = (queue: string) => `${queue}${DEAD_LETTER_SUFFIX}`;

export interface QueueDefinition {
  name: string;
  options?: Omit<Queue, "name">;
}

/**
 * What happens to a contact's later jobs once one of its jobs is dead-lettered. Under `key_strict_fifo`
 * the failed original keeps the contact's key until it is retried or deleted.
 *
 * - `hold`: leave it. The contact waits for `pnpm ops replay` (order matters).
 * - `release`: `releaseDeadLettered` deletes the failed original (the dead-letter copy keeps the
 *   payload), so the contact's next job runs.
 */
export type OnDeadLetter = "hold" | "release";

export interface AppQueueDefinition extends QueueDefinition {
  options: Omit<Queue, "name"> & { deadLetter: string };
  onDeadLetter: OnDeadLetter;
  /** True only for a queue whose handler touches nothing but the database; never triage. */
  drainableAfterResponse: boolean;
}

const DAY = 24 * 60 * 60;

/**
 * Shared by every app queue: one job at a time per contact, in order (`singletonKey` = `contactKey`),
 * and 8 retries with exponential backoff, capped at 1 hour. pg-boss waits between 30 and 60 s after the
 * first failure and doubles from there, so a job that keeps failing is dead-lettered after about 2 to 3
 * hours. `notify` wakes the local worker as soon as a job is sent.
 */
export const SHARED_QUEUE_OPTIONS = {
  policy: "key_strict_fifo",
  retryLimit: 8,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 3600,
  notify: true,
} as const satisfies Omit<Queue, "name">;

/**
 * Conversions and the HubSpot upsert: a call to an outside API, given 120 s. They hold, so the failed
 * job (`deleteAfterSeconds`) and the jobs waiting behind it (`retentionSeconds`) are kept 90 days:
 * pg-boss's defaults (7 and 14 days) would silently release the key, then drop the waiting jobs.
 */
function holdQueue(name: string): AppQueueDefinition {
  return {
    name,
    options: {
      ...SHARED_QUEUE_OPTIONS,
      expireInSeconds: 120,
      retentionSeconds: 90 * DAY,
      deleteAfterSeconds: 90 * DAY,
      deadLetter: deadLetterQueueName(name),
    },
    onDeadLetter: "hold",
    drainableAfterResponse: false,
  };
}

export const APP_QUEUES: readonly AppQueueDefinition[] = [
  {
    name: TRIAGE_QUEUE,
    options: {
      ...SHARED_QUEUE_OPTIONS,
      // The ceiling for one attempt (Phase 5 waits for a Sim run). A dead worker is noticed much sooner,
      // by the heartbeat: the worker touches its job every 20 s, so 90 s tolerates several touches lost
      // to a dropped connection (about 0.4 s a round trip from the Mac to the hosted database).
      expireInSeconds: 600,
      heartbeatSeconds: 90,
      // Jobs wait whenever the Mac is off.
      retentionSeconds: 90 * DAY,
      deleteAfterSeconds: 7 * DAY,
      deadLetter: deadLetterQueueName(TRIAGE_QUEUE),
    },
    // Each triage run re-reads the contact, so a later event may overtake a dead-lettered one.
    onDeadLetter: "release",
    drainableAfterResponse: false,
  },
  holdQueue(CONVERSION_RECORD_QUEUE),
  ...CONVERSION_QUEUES.map(holdQueue),
  holdQueue(HUBSPOT_UPSERT_QUEUE),
];

/**
 * A dead-letter queue: nothing consumes it, so it has the `standard` policy and no dead-letter queue of
 * its own. A job waits there 90 days for `pnpm ops replay`.
 */
export function deadLetterDefinition(queue: AppQueueDefinition): QueueDefinition {
  return {
    name: queue.options.deadLetter,
    options: { policy: "standard", retentionSeconds: 90 * DAY, deleteAfterSeconds: 90 * DAY },
  };
}

/** What `ensureQueues` creates: the dead-letter queues first, because a queue can only name an existing one. */
export function queueDefinitions(
  queues: readonly AppQueueDefinition[] = APP_QUEUES,
): QueueDefinition[] {
  return [...queues.map(deadLetterDefinition), ...queues];
}

export const ALL_QUEUES: readonly QueueDefinition[] = queueDefinitions();

/** The `singletonKey` of every job about one contact: jobs with the same key run one at a time, in order. */
export function contactKey(
  portalId: number | bigint | string,
  contactId: number | bigint | string,
): string {
  return `${portalId}:${contactId}`;
}

/** pg-boss fixes these when a queue is created. */
const IMMUTABLE = ["policy", "partition"] as const;

export class QueueDefinitionError extends Error {
  override name = "QueueDefinitionError";
  constructor(readonly mismatches: readonly string[]) {
    super(
      `${mismatches.join("; ")}. pg-boss can't change this after a queue is created. Fix: deleteQueue in ` +
        "local or test DBs (pnpm --filter @repo/queue reset-local); a migration step in hosted ones.",
    );
  }
}

export interface QueueDrift {
  /** Options that differ and `updateQueue` can change. */
  changed: Record<string, unknown>;
  /** Options that differ and can't be changed, described. */
  immutable: string[];
}

/** How an existing queue differs from its definition. Only the options the definition names are compared. */
export function queueDrift(definition: QueueDefinition, existing: QueueResult): QueueDrift {
  const drift: QueueDrift = { changed: {}, immutable: [] };
  const current = existing as unknown as Record<string, unknown>;
  for (const [option, wanted] of Object.entries(definition.options ?? {})) {
    const has = current[option] ?? null;
    if (has === (wanted ?? null)) continue;
    if ((IMMUTABLE as readonly string[]).includes(option)) {
      drift.immutable.push(
        `queue "${definition.name}" has ${option} "${String(has)}", wanted "${String(wanted)}"`,
      );
    } else {
      drift.changed[option] = wanted;
    }
  }
  return drift;
}

export interface EnsureQueuesResult {
  created: string[];
  updated: { name: string; options: string[] }[];
}

/**
 * Bring the queues in line with their definitions, in order (a dead-letter queue must come before a
 * queue that names it): create each missing one, and `updateQueue` each whose options changed
 * (`createQueue` alone never changes an existing queue). An option pg-boss can't change throws
 * `QueueDefinitionError` before anything is updated. When everything matches, this is one query.
 *
 * Changed options apply to jobs sent from then on; jobs already queued keep the ones they were sent with.
 */
export async function ensureQueues(
  boss: PgBoss,
  definitions: readonly QueueDefinition[] = ALL_QUEUES,
): Promise<EnsureQueuesResult> {
  const names = definitions.map((definition) => definition.name);
  const read = async () => new Map((await boss.getQueues(names)).map((q) => [q.name, q]));
  let existing = await read();
  const check = () => {
    const mismatches = definitions.flatMap((definition) => {
      const queue = existing.get(definition.name);
      return queue ? queueDrift(definition, queue).immutable : [];
    });
    if (mismatches.length > 0) throw new QueueDefinitionError(mismatches);
  };
  check();

  const result: EnsureQueuesResult = { created: [], updated: [] };
  const missing = definitions.filter((definition) => !existing.has(definition.name));
  if (missing.length > 0) {
    for (const { name, options } of missing) {
      // ON CONFLICT DO NOTHING: if another process created it meanwhile, the re-read below compares it.
      await boss.createQueue(name, options);
      result.created.push(name);
    }
    existing = await read();
    check();
  }
  for (const definition of definitions) {
    const queue = existing.get(definition.name);
    if (!queue) throw new Error(`queue "${definition.name}" is still missing after createQueue`);
    const { changed } = queueDrift(definition, queue);
    const options = Object.keys(changed);
    if (options.length === 0) continue;
    await boss.updateQueue(definition.name, changed);
    result.updated.push({ name: definition.name, options });
  }
  return result;
}

import type { PgBoss } from "pg-boss";
import {
  type BlockedKey,
  findBlockedKeys,
  pgBossSchema,
  type SchemaOption,
} from "./dead-letter.ts";
import { APP_QUEUES, type AppQueueDefinition, deadLetterDefinition, queueDrift } from "./queues.ts";

export const JOB_STATES = [
  "created",
  "retry",
  "active",
  "completed",
  "cancelled",
  "failed",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface QueueReport {
  queue: string;
  onDeadLetter: AppQueueDefinition["onDeadLetter"];
  /** Jobs stored, by state, counted from the job table now (not pg-boss's cached counts). */
  states: Record<JobState, number>;
  /** Age of the oldest job still waiting (`created` or `retry`), by the database's clock. */
  oldestWaitingSeconds: number | null;
  deadLetterQueue: string;
  /** Jobs in the dead-letter queue. */
  deadLetterSize: number;
  blocked: BlockedKey[];
  /** Empty when the queue is healthy. */
  problems: string[];
}

export interface QueuesReport {
  queues: QueueReport[];
  /** Queues in the schema that no definition names (the Spike A queues, for example). */
  other: string[];
  healthy: boolean;
}

/** What `pnpm ops queues` shows. Read-only: it creates and changes nothing. */
export async function inspectQueues(
  boss: PgBoss,
  options: SchemaOption & { queues?: readonly AppQueueDefinition[] } = {},
): Promise<QueuesReport> {
  const schema = pgBossSchema(options);
  const definitions = options.queues ?? APP_QUEUES;
  const existing = new Map((await boss.getQueues()).map((queue) => [queue.name, queue]));
  const { rows } = await boss.getDb().executeSql(
    `SELECT name, state::text AS state, count(*)::int AS jobs,
            extract(epoch FROM now() - min(created_on))::float AS oldest_seconds
       FROM ${schema}.job GROUP BY name, state`,
  );
  const counted = rows as { name: string; state: JobState; jobs: number; oldest_seconds: number }[];
  const blockedKeys = await findBlockedKeys(boss, definitions);

  const queues = definitions.map((definition): QueueReport => {
    const { name, onDeadLetter } = definition;
    const deadLetterQueue = definition.options.deadLetter;
    const mine = counted.filter((row) => row.name === name);
    const states = Object.fromEntries(
      JOB_STATES.map((state) => [state, mine.find((row) => row.state === state)?.jobs ?? 0]),
    ) as Record<JobState, number>;
    const waiting = mine
      .filter((row) => row.state === "created" || row.state === "retry")
      .map((row) => row.oldest_seconds);
    const deadLetterSize = counted
      .filter((row) => row.name === deadLetterQueue)
      .reduce((sum, row) => sum + row.jobs, 0);
    const blocked = blockedKeys.filter((key) => key.queue === name);

    const problems: string[] = [];
    for (const wanted of [definition, deadLetterDefinition(definition)]) {
      const queue = existing.get(wanted.name);
      if (!queue) {
        problems.push(`queue "${wanted.name}" doesn't exist yet`);
        continue;
      }
      const { changed, immutable } = queueDrift(wanted, queue);
      problems.push(...immutable);
      const differing = Object.keys(changed);
      if (differing.length > 0) {
        problems.push(`queue "${wanted.name}" differs in ${differing.join(", ")}`);
      }
    }
    if (deadLetterSize > 0) problems.push(`${deadLetterSize} dead-lettered`);
    if (blocked.length > 0) problems.push(`${blocked.length} blocked key(s)`);

    return {
      queue: name,
      onDeadLetter,
      states,
      oldestWaitingSeconds:
        waiting.length > 0 ? Math.max(0, Math.round(Math.max(...waiting))) : null,
      deadLetterQueue,
      deadLetterSize,
      blocked,
      problems,
    };
  });

  const known = new Set(definitions.flatMap((d) => [d.name, d.options.deadLetter]));
  return {
    queues,
    other: [...existing.keys()]
      .filter((name) => !known.has(name) && !name.startsWith("__pgboss__"))
      .sort(),
    healthy: queues.every((queue) => queue.problems.length === 0),
  };
}

import { createBoss } from "./boss.ts";
import {
  APP_QUEUES,
  type AppQueueDefinition,
  deadLetterDefinition,
  ensureQueues,
  queueDefinitions,
  queueDrift,
} from "./queues.ts";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Throws unless the URL points at this machine. Never echoes the URL: it holds the password. */
export function assertLocalDatabase(connectionString: string): void {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("reset-local: the database URL isn't a valid URL");
  }
  // node-postgres lets a `host` parameter replace the URL's host.
  const hosts = [url.hostname, ...url.searchParams.getAll("host")];
  if (!hosts.every((host) => LOCAL_HOSTS.has(host.toLowerCase()))) {
    throw new Error(
      "reset-local: refusing a database that isn't on localhost. In a hosted database, changing a " +
        "queue's policy is a migration step.",
    );
  }
}

export interface ResetOptions {
  /** Delete every app queue, not only the mismatched ones. */
  all?: boolean;
  dryRun?: boolean;
  queues?: readonly AppQueueDefinition[];
  /** Tests only. */
  schema?: string;
}

export interface ResetResult {
  dryRun: boolean;
  /** Deleted (or, in a dry run, to be deleted), with the jobs each held. */
  deleted: { queue: string; jobs: number }[];
  created: string[];
  updated: { name: string; options: string[] }[];
}

export async function resetLocalQueues(
  connectionString: string,
  options: ResetOptions = {},
): Promise<ResetResult> {
  assertLocalDatabase(connectionString);
  const queues = options.queues ?? APP_QUEUES;
  const boss = createBoss({
    mode: "vercel",
    connectionString,
    overrides: options.schema ? { schema: options.schema } : undefined,
  });
  await boss.start();
  try {
    const existing = new Map((await boss.getQueues()).map((queue) => [queue.name, queue]));
    const mismatched = (name: string, definition = queueDefinitions(queues)) => {
      const wanted = definition.find((d) => d.name === name);
      const has = existing.get(name);
      return !!wanted && !!has && queueDrift(wanted, has).immutable.length > 0;
    };
    const doomed: string[] = [];
    // A queue goes before its dead-letter queue, which it references.
    for (const queue of queues) {
      const deadLetter = deadLetterDefinition(queue).name;
      const dropDeadLetter = options.all || mismatched(deadLetter);
      if (options.all || dropDeadLetter || mismatched(queue.name)) doomed.push(queue.name);
      if (dropDeadLetter) doomed.push(deadLetter);
    }
    const result: ResetResult = {
      dryRun: options.dryRun ?? false,
      deleted: [],
      created: [],
      updated: [],
    };
    for (const name of doomed) {
      if (!existing.has(name)) continue;
      const jobs = (await boss.findJobs(name, { limit: 100_000 })).length;
      if (!options.dryRun) await boss.deleteQueue(name);
      result.deleted.push({ queue: name, jobs });
    }
    if (!options.dryRun) {
      Object.assign(result, await ensureQueues(boss, queueDefinitions(queues)));
    }
    return result;
  } finally {
    await boss.stop();
  }
}

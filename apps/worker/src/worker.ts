import { errorText } from "@repo/core";
import {
  APP_QUEUES,
  type AppQueueDefinition,
  ensureQueues,
  type PgBoss,
  type QueueHandlers,
  queueDefinitions,
  releaseDeadLettered,
  startBossWithRetry,
  workQueue,
} from "@repo/queue";

/**
 * The long-running local worker (PLAN Phase 4.3): works every app queue it has a handler for, releases
 * contacts held behind dead-lettered `release`-queue jobs, and restarts pg-boss if LISTEN failed.
 */

/** Touch a running job this often. With `heartbeatSeconds` 90 on triage, a few lost touches are harmless. */
export const HEARTBEAT_REFRESH_SECONDS = 20;
/**
 * The poll behind LISTEN. NOTIFY wakes the worker for a newly sent job only: a retry that comes due, a
 * released contact, a replayed job or the next job of a contact waits for this poll (pg-boss's default is
 * 30 s). Without LISTEN, pg-boss polls every `POLL_SECONDS`.
 */
export const NOTIFY_POLL_SECONDS = 10;
export const POLL_SECONDS = 2;
/** How often to look for dead-lettered jobs to release. About 0.4 s a query against the hosted database. */
export const RELEASE_INTERVAL_SECONDS = 15;
/** How long a stop waits for running jobs. Longer ones are failed by pg-boss and retried. */
export const STOP_TIMEOUT_MS = 30_000;
/** Pauses before each restart after a failed LISTEN. After the last one the worker keeps polling. */
export const LISTEN_RESTART_DELAYS_MS = [5_000, 30_000, 120_000, 600_000] as const;

const LISTEN_WARNING = "listen_notify_unavailable";

export interface WorkerOptions {
  /** A fresh, unstarted `worker`-mode instance. */
  makeBoss: () => PgBoss;
  handlers: QueueHandlers;
  log: (event: Record<string, unknown>) => void;
  queues?: readonly AppQueueDefinition[];
  schema?: string;
  releaseIntervalSeconds?: number;
  /** Both poll intervals (tests). Default: `POLL_SECONDS` and `NOTIFY_POLL_SECONDS`. */
  pollSeconds?: number;
  stopTimeoutMs?: number;
  listenRestartDelaysMs?: readonly number[];
  /** Workers per queue in this process, each taking one job at a time. Default 1. */
  concurrency?: number;
}

export interface Worker {
  /** The current instance (a restart replaces it). */
  boss(): PgBoss;
  /** Stop taking jobs, wait for the running ones, close the connections. Safe to call twice. */
  stop(): Promise<void>;
}

export async function startWorker(options: WorkerOptions): Promise<Worker> {
  const {
    handlers,
    log,
    queues = APP_QUEUES,
    releaseIntervalSeconds = RELEASE_INTERVAL_SECONDS,
    stopTimeoutMs = STOP_TIMEOUT_MS,
    listenRestartDelaysMs = LISTEN_RESTART_DELAYS_MS,
    concurrency = 1,
  } = options;
  let boss: PgBoss;
  let listenFailed = false;
  let restarts = 0;
  let stopping: Promise<void> | undefined;
  let releaseTimer: NodeJS.Timeout | undefined;
  let restartTimer: NodeJS.Timeout | undefined;
  /** Releases and restarts run one at a time, so a release never meets a stopping instance. */
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.catch(() => {});
    return next;
  };
  async function connect(): Promise<void> {
    listenFailed = false;
    boss = await startBossWithRetry(
      () => {
        const instance = options.makeBoss();
        instance.on("warning", (warning: { message: string; data?: { type?: string } }) => {
          log({ msg: "pg-boss warning", type: warning.data?.type, warning: warning.message });
          if (warning.data?.type === LISTEN_WARNING) listenFailed = true;
        });
        return instance;
      },
      { log: (line) => log({ msg: line }) },
    );
    try {
      const ensured = await ensureQueues(boss, queueDefinitions(queues));
      const consumed: string[] = [];
      for (const [name, handler] of Object.entries(handlers)) {
        const definition = queues.find((queue) => queue.name === name);
        if (!definition) throw new Error(`worker: no queue definition for handler "${name}"`);
        const instance = boss;
        for (let n = 0; n < concurrency; n++) {
          const workerId: string = await workQueue(
            instance,
            name,
            handler,
            {
              pollingIntervalSeconds: options.pollSeconds ?? POLL_SECONDS,
              notifyPollingIntervalSeconds: options.pollSeconds ?? NOTIFY_POLL_SECONDS,
              ...(definition.options.heartbeatSeconds
                ? { heartbeatRefreshSeconds: HEARTBEAT_REFRESH_SECONDS }
                : {}),
            },
            // Look again as soon as this job is settled. Otherwise pg-boss sleeps a whole poll after
            // every job, and the backlog from a Mac that was off drains one job per poll.
            () => instance.notifyWorker(workerId),
          );
        }
        consumed.push(name);
      }
      log({
        msg: "worker ready",
        consuming: consumed,
        // The conversion queues and `hubspot-upsert` need the HubSpot app's credentials.
        noHandlerYet: queues.map((queue) => queue.name).filter((name) => !consumed.includes(name)),
        created: ensured.created,
        updated: ensured.updated,
        listening: !listenFailed,
      });
    } catch (error) {
      await boss.stop({ graceful: false });
      throw error;
    }
  }

  function scheduleRestart(): void {
    if (!listenFailed || stopping) return;
    const delay = listenRestartDelaysMs[restarts];
    if (delay === undefined) {
      log({ msg: "LISTEN still unavailable: polling only", restarts });
      return;
    }
    log({ msg: "LISTEN unavailable: restarting pg-boss", inMs: delay });
    restartTimer = setTimeout(() => {
      void exclusive(async () => {
        if (stopping) return;
        restarts++;
        await boss.stop({ timeout: stopTimeoutMs });
        await connect();
      }).then(scheduleRestart, (error: unknown) => {
        // Nothing is consuming any more: exit non-zero rather than look alive.
        log({ msg: "worker restart failed", error: errorText(error) });
        process.exitCode = 1;
        process.kill(process.pid, "SIGTERM");
      });
    }, delay);
  }

  function scheduleRelease(): void {
    if (stopping) return;
    releaseTimer = setTimeout(() => {
      void exclusive(async () => {
        if (stopping) return;
        const { released, kept } = await releaseDeadLettered(boss, queues, {
          schema: options.schema,
        });
        for (const job of released) {
          log({
            msg: "released after dead-letter",
            queue: job.queue,
            key: job.key,
            jobId: job.jobId,
          });
        }
        for (const job of kept) {
          log({
            msg: "blocked key with no dead-letter copy: not released",
            queue: job.queue,
            key: job.key,
            jobId: job.jobId,
          });
        }
      })
        .catch((error: unknown) => log({ msg: "release pass failed", error: errorText(error) }))
        .finally(scheduleRelease);
    }, releaseIntervalSeconds * 1000);
  }

  await connect();
  scheduleRestart();
  scheduleRelease();

  return {
    boss: () => boss,
    stop() {
      if (!stopping) {
        clearTimeout(releaseTimer);
        clearTimeout(restartTimer);
        stopping = exclusive(() => boss.stop({ graceful: true, timeout: stopTimeoutMs }));
      }
      return stopping;
    },
  };
}

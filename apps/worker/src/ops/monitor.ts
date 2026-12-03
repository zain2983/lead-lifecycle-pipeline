// Sentry cron monitors for the scheduled `ops` commands (docs/adr/0023-sentry.md). The schedules below are
// the ones in .github/workflows (cron is UTC there and here). Sentry creates or updates each monitor from the
// first check-in, so nothing is configured in its UI.

export interface MonitorConfig {
  schedule: { type: "crontab"; value: string };
  /** Minutes a check-in may be late before Sentry calls it missed. GitHub delays scheduled runs. */
  checkinMargin: number;
  /** Minutes a run may take (the workflow's own timeout). */
  maxRuntime: number;
  timezone: "UTC";
}

/** The command name as typed after `pnpm ops`. */
export const CRON_MONITORS: Readonly<Record<string, MonitorConfig>> = {
  // sweeper.yml: every ten minutes. The daily 05:33 run is one more check-in, off the schedule.
  sweep: {
    schedule: { type: "crontab", value: "7-59/10 * * * *" },
    checkinMargin: 15,
    maxRuntime: 10,
    timezone: "UTC",
  },
  // reconcile.yml: daily, then retention in the same job.
  reconcile: {
    schedule: { type: "crontab", value: "17 6 * * *" },
    checkinMargin: 60,
    maxRuntime: 15,
    timezone: "UTC",
  },
  retention: {
    schedule: { type: "crontab", value: "17 6 * * *" },
    checkinMargin: 60,
    maxRuntime: 15,
    timezone: "UTC",
  },
};

export type CheckInEvent =
  | { monitorSlug: string; status: "in_progress" }
  | { monitorSlug: string; status: "ok" | "error"; checkInId: string; duration: number };

/** `Sentry.captureCheckIn`'s shape, so a test can stand in for it. */
export type CheckIn = (checkIn: CheckInEvent, config: MonitorConfig) => string;

/** Runs a command and returns its exit code. */
export type RunCommand = () => Promise<number>;
export type CronRunner = (command: string, run: RunCommand) => Promise<number>;

/** No monitoring: just run it. */
export const unmonitored: CronRunner = (_command, run) => run();

/**
 * Wraps a command in an `in_progress` check-in and then `ok` (exit code 0) or `error` (any other code, or a
 * throw, which is rethrown). A command with no monitor above runs bare.
 */
export function cronRunner(checkIn: CheckIn): CronRunner {
  return async (command, run) => {
    const config = CRON_MONITORS[command];
    if (!config) return run();
    const monitorSlug = `ops-${command}`;
    const started = Date.now();
    const checkInId = checkIn({ monitorSlug, status: "in_progress" }, config);
    const finish = (status: "ok" | "error") =>
      checkIn({ monitorSlug, status, checkInId, duration: (Date.now() - started) / 1000 }, config);
    try {
      const code = await run();
      finish(code === 0 ? "ok" : "error");
      return code;
    } catch (error) {
      finish("error");
      throw error;
    }
  };
}

import { errorText, logLine } from "@repo/core";
import {
  assertDrainableAfterResponse,
  drainQueues,
  type PgBoss,
  type QueueHandlers,
} from "@repo/queue";
import { startWebBoss, webDb } from "./db.ts";

/**
 * The `after()` drain of the webhook route (PLAN Phase 4.3): DB-only queues only, so never `triage`.
 *
 * **Part B has none**: every app queue calls Sim or an outside API, so `AFTER_HANDLERS` is empty and the
 * route schedules nothing. To add one, give its queue definition `drainableAfterResponse: true` and put
 * its handler here.
 */
export const AFTER_HANDLERS: QueueHandlers = {};

/** The drain's budget; the route's `maxDuration` covers it plus start and stop. */
export const DRAIN_SECONDS = 20;

export async function drainAfterResponse(
  databaseUrl: string,
  handlers: QueueHandlers = AFTER_HANDLERS,
  log: (event: Record<string, unknown>) => void = (event) => console.info(logLine(event)),
): Promise<void> {
  let boss: PgBoss | undefined;
  try {
    boss = await startWebBoss(webDb(databaseUrl));
    const summary = await drainQueues(boss, handlers, { timeoutSeconds: DRAIN_SECONDS });
    log({ msg: "after() drain", ...summary });
  } catch (error) {
    // The response is already sent and the jobs are stored: the sweeper or the worker picks them up.
    log({
      msg: "after() drain failed",
      error: errorText(error),
    });
  } finally {
    await boss?.stop({ timeout: 5_000 });
  }
}

/** Call `schedule` (Next's `after`) only when there is something this process may drain. */
export function scheduleAfterDrain(
  schedule: (task: () => Promise<void>) => void,
  databaseUrl: string,
  handlers: QueueHandlers = AFTER_HANDLERS,
): boolean {
  if (Object.keys(handlers).length === 0) return false;
  assertDrainableAfterResponse(handlers);
  schedule(() => drainAfterResponse(databaseUrl, handlers));
  return true;
}

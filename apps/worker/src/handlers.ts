import {
  type QueueHandlers,
  SPIKE_ECHO_QUEUE,
  SPIKE_KILL_QUEUE,
  spikeEchoHandler,
  TRIAGE_QUEUE,
} from "@repo/queue";
import { createTriageHandler, type TriageDeps } from "./triage.ts";

/**
 * What `pnpm ops sweep --once` may work: every queue with a handler here. Never `triage` (sweepOnce
 * refuses it). `shared` are the `conversion-*` handlers (conversions.ts) and `hubspot-upsert`
 * (hubspot-upsert.ts). The two spike queues exist only where a Spike A check created them.
 */
export function sweeperHandlers(shared: QueueHandlers = {}): QueueHandlers {
  return {
    [SPIKE_ECHO_QUEUE]: spikeEchoHandler("sweeper"),
    [SPIKE_KILL_QUEUE]: spikeEchoHandler("sweeper"),
    ...shared,
  };
}

/** What the local worker consumes. `triage` is its alone: only this process can reach Sim. */
export function localWorkerHandlers(deps: TriageDeps, shared: QueueHandlers = {}): QueueHandlers {
  return { [TRIAGE_QUEUE]: createTriageHandler(deps), ...shared };
}

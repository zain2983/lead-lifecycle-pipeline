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
 * refuses it). Part B has no handler for `conversion-*` (Phase 10) or `hubspot-upsert` (Phase 9), and
 * nothing sends to them yet. The two spike queues exist only where a Spike A check created them.
 */
export const sweeperHandlers: QueueHandlers = {
  [SPIKE_ECHO_QUEUE]: spikeEchoHandler("sweeper"),
  [SPIKE_KILL_QUEUE]: spikeEchoHandler("sweeper"),
};

/** What the local worker consumes. `triage` is its alone: only this process can reach Sim. */
export function localWorkerHandlers(deps: TriageDeps): QueueHandlers {
  return { [TRIAGE_QUEUE]: createTriageHandler(deps) };
}

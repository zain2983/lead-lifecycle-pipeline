import type { AdDestinationName } from "@repo/core";
import type { Job, JobHandler, QueueHandlers } from "@repo/queue";
import { deliver, pollGoogle, QUEUE_OF } from "./deliver.ts";
import type { DeliveryDeps } from "./deps.ts";
import { recordConversion } from "./events.ts";
import { parseDeliveryJob } from "./jobs.ts";

const defaultLog = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

/**
 * The handler of one conversion queue. A `crm_change` job records the conversion event (if the change is
 * one) and then delivers it to this queue's destination. The job's output and log line hold IDs, states and
 * reason codes only.
 */
export function createConversionHandler(
  destination: AdDestinationName,
  deps: DeliveryDeps,
): JobHandler {
  const log = deps.log ?? defaultLog;
  return async (job: Job<unknown>) => {
    const data = parseDeliveryJob(job.data);
    let result: Record<string, unknown>;
    if (data.kind === "poll") {
      if (destination !== "google") throw new TypeError("only Google requests are polled");
      result = { conversionEventId: data.conversionEventId, ...(await pollGoogle(deps, data)) };
    } else if (data.kind === "send") {
      result = {
        conversionEventId: data.conversionEventId,
        ...(await deliver(deps, destination, data.conversionEventId)),
      };
    } else {
      const recorded = await recordConversion(deps, data);
      result =
        recorded.outcome === "skipped"
          ? { ...recorded }
          : {
              conversionEventId: recorded.event.id,
              action: recorded.event.action,
              tier: recorded.event.tier,
              recordedBy: recorded.event.recordedBy,
              ...(await deliver(deps, destination, recorded.event.id)),
            };
    }
    log({ msg: "conversion job", destination, jobId: job.id, kind: data.kind, ...result });
    return result;
  };
}

/** Both conversion queues' handlers. */
export function conversionHandlers(deps: DeliveryDeps): QueueHandlers {
  return {
    [QUEUE_OF.google]: createConversionHandler("google", deps),
    [QUEUE_OF.meta]: createConversionHandler("meta", deps),
  };
}

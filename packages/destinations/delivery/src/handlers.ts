import { type AdDestinationName, isRetryable, logLine } from "@repo/core";
import { classifyHubSpotError } from "@repo/crm-hubspot";
import { type Job, type JobHandler, PermanentJobError, type QueueHandlers } from "@repo/queue";
import { deliver, pollGoogle, QUEUE_OF, RetryableDeliveryError } from "./deliver.ts";
import type { DeliveryDeps } from "./deps.ts";
import { recordConversion } from "./events.ts";
import { parseDeliveryJob } from "./jobs.ts";
import { recordSalesforceConversion } from "./salesforce.ts";

const defaultLog = (event: Record<string, unknown>) => console.info(logLine(event));

/**
 * The handler of one conversion queue. A `crm_change` or `salesforce_change` job records the conversion event
 * (if the change is one) and then delivers it to this queue's destination. The job's output and log line hold IDs, states and
 * reason codes only.
 */
export function createConversionHandler(
  destination: AdDestinationName,
  deps: DeliveryDeps,
): JobHandler {
  const log = deps.log ?? defaultLog;
  const handle = async (job: Job<unknown>) => {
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
      const recorded =
        data.kind === "salesforce_change"
          ? await recordSalesforceConversion(deps, data)
          : await recordConversion(deps, data);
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
  return async (job: Job<unknown>) => {
    try {
      return await handle(job);
    } catch (error) {
      // A delivery's own errors are already in the ledger. A HubSpot read has no attempt row, so its
      // class travels with the job: in its output, and so on the dead-letter copy.
      const errorClass = classifyHubSpotError(error);
      if (!errorClass) throw error;
      const message = error instanceof Error ? error.message : String(error);
      log({ msg: "conversion job failed", destination, jobId: job.id, errorClass });
      if (!isRetryable(errorClass)) {
        throw new PermanentJobError(`hubspot: ${message}`, errorClass, { cause: error });
      }
      const { retryAfterMs } = error as { retryAfterMs?: number };
      throw new RetryableDeliveryError(`hubspot: ${message}`, errorClass, retryAfterMs);
    }
  };
}

/** Every conversion queue's handler. */
export function conversionHandlers(deps: DeliveryDeps): QueueHandlers {
  return {
    [QUEUE_OF.google]: createConversionHandler("google", deps),
    [QUEUE_OF.meta]: createConversionHandler("meta", deps),
    [QUEUE_OF.microsoft]: createConversionHandler("microsoft", deps),
    [QUEUE_OF.tiktok]: createConversionHandler("tiktok", deps),
  };
}

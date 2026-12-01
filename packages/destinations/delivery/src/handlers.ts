import { type AdDestinationName, isRetryable, logLine } from "@repo/core";
import { classifyHubSpotError } from "@repo/crm-hubspot";
import {
  CONVERSION_RECORD_QUEUE,
  conversionJobKey,
  type Job,
  type JobHandler,
  PermanentJobError,
  type QueueHandlers,
} from "@repo/queue";
import { deliver, pollGoogle, QUEUE_OF, RetryableDeliveryError } from "./deliver.ts";
import type { DeliveryDeps } from "./deps.ts";
import { type RecordOutcome, recordConversion } from "./events.ts";
import { fanOut } from "./fan-out.ts";
import { recordGoHighLevelConversion } from "./gohighlevel.ts";
import {
  type DeliveryJobData,
  gohighlevelJobKey,
  parseDeliveryJob,
  salesforceJobKey,
} from "./jobs.ts";
import { recordSalesforceConversion } from "./salesforce.ts";

const defaultLog = (event: Record<string, unknown>) => console.info(logLine(event));

const describeEvent = ({ event }: Extract<RecordOutcome, { outcome: "event" }>) => ({
  conversionEventId: event.id,
  action: event.action,
  tier: event.tier,
  recordedBy: event.recordedBy,
});

type ChangeJobData = Extract<
  DeliveryJobData,
  { kind: "crm_change" | "salesforce_change" | "gohighlevel_change" }
>;

function recordChange(deps: DeliveryDeps, data: ChangeJobData) {
  switch (data.kind) {
    case "crm_change":
      return recordConversion(deps, data);
    case "salesforce_change":
      return recordSalesforceConversion(deps, data);
    case "gohighlevel_change":
      return recordGoHighLevelConversion(deps, data);
  }
}

/** The FIFO key of the record a change belongs to: its sends keep its order. */
async function changeKey(deps: DeliveryDeps, data: ChangeJobData): Promise<string> {
  switch (data.kind) {
    case "crm_change":
      return conversionJobKey(data.portalId, data.objectType, data.objectId);
    case "salesforce_change":
      return salesforceJobKey(
        await deps.prisma.salesforceChangeEvent.findUniqueOrThrow({
          where: { id: BigInt(data.changeId) },
        }),
      );
    case "gohighlevel_change":
      return gohighlevelJobKey(
        await deps.prisma.goHighLevelEvent.findUniqueOrThrow({
          where: { id: BigInt(data.ghlChangeId) },
        }),
      );
  }
}

/** The job's output and log line, and HubSpot failures turned into their error classes. */
function logged(
  queue: { destination?: AdDestinationName },
  deps: DeliveryDeps,
  work: (job: Job<unknown>, data: DeliveryJobData) => Promise<Record<string, unknown>>,
): JobHandler {
  const log = deps.log ?? defaultLog;
  return async (job: Job<unknown>) => {
    try {
      const data = parseDeliveryJob(job.data);
      const result = await work(job, data);
      log({ msg: "conversion job", ...queue, jobId: job.id, kind: data.kind, ...result });
      return result;
    } catch (error) {
      // A delivery's own errors are already in the ledger. A HubSpot read has no attempt row, so its
      // class travels with the job: in its output, and so on the dead-letter copy.
      const errorClass = classifyHubSpotError(error);
      if (!errorClass) throw error;
      const message = error instanceof Error ? error.message : String(error);
      log({ msg: "conversion job failed", ...queue, jobId: job.id, errorClass });
      if (!isRetryable(errorClass)) {
        throw new PermanentJobError(`hubspot: ${message}`, errorClass, { cause: error });
      }
      const { retryAfterMs } = error as { retryAfterMs?: number };
      throw new RetryableDeliveryError(`hubspot: ${message}`, errorClass, retryAfterMs);
    }
  };
}

/**
 * The `conversion-record` queue: a `crm_change`, `salesforce_change` or `gohighlevel_change` job records the
 * conversion event (if the change is one), reading the CRM once, and fans it out to the destinations; a `fan_out` job does the
 * second half for a website `lead`. The job's output and log line hold IDs, states and reason codes only.
 */
export function createRecordHandler(deps: DeliveryDeps): JobHandler {
  return logged({}, deps, async (job, data) => {
    if (data.kind === "send" || data.kind === "poll") {
      throw new TypeError(`conversion-record job: ${data.kind} belongs on a destination's queue`);
    }
    if (data.kind === "fan_out") {
      const { conversionEventId } = data;
      const destinations = await fanOut(deps, conversionEventId, {
        jobId: job.id,
        singletonKey: `wait:${conversionEventId}`,
      });
      return destinations
        ? { conversionEventId, destinations }
        : { outcome: "skipped", reason: "conversion_event_not_found" };
    }
    const recorded = await recordChange(deps, data);
    if (recorded.outcome === "skipped") return { ...recorded };
    const singletonKey = await changeKey(deps, data);
    const destinations = await fanOut(deps, recorded.event.id, { jobId: job.id, singletonKey });
    return { ...describeEvent(recorded), destinations };
  });
}

/**
 * The handler of one destination's queue: `send` and `poll`. A change queued here before `conversion-record`
 * existed is still recorded, then delivered to this destination.
 */
export function createConversionHandler(
  destination: AdDestinationName,
  deps: DeliveryDeps,
): JobHandler {
  return logged({ destination }, deps, async (_job, data) => {
    if (data.kind === "poll") {
      if (destination !== "google") throw new TypeError("only Google requests are polled");
      return {
        conversionEventId: data.conversionEventId,
        ...(await pollGoogle(deps, data)),
      };
    }
    if (data.kind === "fan_out") throw new TypeError("a fan_out job belongs on conversion-record");
    if (data.kind === "send") {
      return {
        conversionEventId: data.conversionEventId,
        ...(await deliver(deps, destination, data.conversionEventId)),
      };
    }
    const recorded = await recordChange(deps, data);
    if (recorded.outcome === "skipped") return { ...recorded };
    return {
      ...describeEvent(recorded),
      ...(await deliver(deps, destination, recorded.event.id)),
    };
  });
}

/** Every conversion queue's handler. */
export function conversionHandlers(deps: DeliveryDeps): QueueHandlers {
  return {
    [CONVERSION_RECORD_QUEUE]: createRecordHandler(deps),
    [QUEUE_OF.google]: createConversionHandler("google", deps),
    [QUEUE_OF.meta]: createConversionHandler("meta", deps),
    [QUEUE_OF.microsoft]: createConversionHandler("microsoft", deps),
    [QUEUE_OF.tiktok]: createConversionHandler("tiktok", deps),
  };
}

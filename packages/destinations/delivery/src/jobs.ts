import { deterministicJobId } from "@repo/core";
import type { ConversionCrmJobData } from "@repo/queue";

/** A stored Salesforce change (`salesforce_change_event.id`) that may be a conversion. */
export interface SalesforceChangeJobData {
  kind: "salesforce_change";
  changeId: string;
}

/**
 * The jobs on a `conversion-*` queue. `crm_change` comes from the webhook intake, `salesforce_change`
 * from the Salesforce subscription; `send` and `poll` are follow-ups. A website `lead` made by the form (Phase 9) is a `send`. No job holds personal data.
 */
export type DeliveryJobData =
  | ConversionCrmJobData
  | SalesforceChangeJobData
  | { kind: "send"; conversionEventId: string }
  | {
      kind: "poll";
      conversionEventId: string;
      requestId: string;
      /** 1 for the first status check. */
      poll: number;
      /** When the platform accepted the request: the 24-hour limit counts from here. */
      sentAt: string;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMERIC = /^\d+$/;

export function parseDeliveryJob(data: unknown): DeliveryJobData {
  const job = (data ?? {}) as Record<string, unknown>;
  const need = (name: string, test: RegExp) => {
    const value = job[name];
    if (typeof value !== "string" || !test.test(value)) {
      throw new TypeError(`conversion job: ${name} is missing or malformed`);
    }
    return value;
  };
  switch (job.kind) {
    case "crm_change":
      need("crmEventId", NUMERIC);
      need("portalId", NUMERIC);
      need("objectId", NUMERIC);
      need("objectType", /^(contact|deal)$/);
      break;
    case "salesforce_change":
      need("changeId", NUMERIC);
      break;
    case "send":
      need("conversionEventId", UUID);
      break;
    case "poll":
      need("conversionEventId", UUID);
      need("requestId", /./);
      need("sentAt", /./);
      if (!Number.isInteger(job.poll)) throw new TypeError("conversion job: poll is missing");
      break;
    default:
      throw new TypeError(`conversion job: unknown kind ${String(job.kind)}`);
  }
  return job as unknown as DeliveryJobData;
}

export function sendJob(queue: string, conversionEventId: string, startAfter: Date) {
  return {
    queue,
    data: { kind: "send", conversionEventId } satisfies DeliveryJobData,
    id: deterministicJobId(`${queue}:send:${conversionEventId}:${startAfter.getTime()}`),
    // Its own FIFO key: a job that waits must not hold the contact's later jobs.
    singletonKey: `wait:${conversionEventId}`,
    startAfter,
  };
}

export function pollJob(
  queue: string,
  data: Omit<Extract<DeliveryJobData, { kind: "poll" }>, "kind">,
  startAfter: Date,
) {
  return {
    queue,
    data: { kind: "poll", ...data } satisfies DeliveryJobData,
    id: deterministicJobId(`${queue}:poll:${data.requestId}:${data.poll}`),
    singletonKey: `poll:${data.requestId}`,
    startAfter,
  };
}

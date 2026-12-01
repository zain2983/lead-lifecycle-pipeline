import { deterministicJobId } from "@repo/core";
import type { ConversionCrmJobData } from "@repo/queue";

/** A stored Salesforce change (`salesforce_change_event.id`) that may be a conversion. */
export interface SalesforceChangeJobData {
  kind: "salesforce_change";
  changeId: string;
}

/** A stored GoHighLevel delivery (`gohighlevel_event.id`) that may be a conversion. */
export interface GoHighLevelChangeJobData {
  kind: "gohighlevel_change";
  /** Not `changeId`: that is a Salesforce row's, and the two count from 1 each. */
  ghlChangeId: string;
}

/**
 * The jobs on the `conversion-*` queues. On `conversion-record`: `crm_change` from the webhook intake,
 * `salesforce_change` from the Salesforce subscription, `gohighlevel_change` from GoHighLevel's webhook, `fan_out` for a website `lead` made by the form.
 * On a destination's queue: `send` and `poll`. (A destination queue still takes a change itself, for jobs
 * queued before `conversion-record`.) No job holds personal data.
 */
export type DeliveryJobData =
  | ConversionCrmJobData
  | SalesforceChangeJobData
  | GoHighLevelChangeJobData
  | { kind: "fan_out"; conversionEventId: string }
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
    case "gohighlevel_change":
      need("ghlChangeId", NUMERIC);
      break;
    case "fan_out":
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

/** The FIFO key of one Salesforce record's jobs. */
export const salesforceJobKey = (row: { orgId: string; recordId: string }) =>
  `sf:${row.orgId}:${row.recordId}`;

/** The FIFO key of one GoHighLevel opportunity's jobs. */
export const gohighlevelJobKey = (row: { locationId: string; objectId: string }) =>
  `ghl:${row.locationId}:${row.objectId}`;

/** The job that fans a website `lead` out to the destinations. */
export function fanOutJob(queue: string, conversionEventId: string) {
  return {
    queue,
    data: { kind: "fan_out", conversionEventId } satisfies DeliveryJobData,
    id: deterministicJobId(`${queue}:fan-out:${conversionEventId}`),
    singletonKey: `wait:${conversionEventId}`,
  };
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

/**
 * `startAfter` for pg-boss as seconds from now. A date is compared with the database's clock, so a worker
 * whose clock is off would start the job early or late by that much; seconds are counted by the database.
 */
export function relativeStartAfter(startAfter: Date, now: Date): number {
  return Math.max(0, Math.ceil((startAfter.getTime() - now.getTime()) / 1000));
}

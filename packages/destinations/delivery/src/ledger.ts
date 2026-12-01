import { type AdDestinationName, ROUTING_RULE_VERSION } from "@repo/core";
import { Prisma, type PrismaClient } from "@repo/db";
import { withSpan } from "@repo/telemetry";

/**
 * The delivery ledger (PLAN Phase 10.6). Every send is one append-only `delivery_attempt`; the current
 * state per event and destination is `delivery_status`; every answer to a status check is an append-only
 * `delivery_check`. A timeout is `unknown`, never `rejected` or `accepted`.
 *
 * The rules that keep one conversion from being sent twice:
 * - a row that is `accepted`, `partial`, `duplicate` or `rejected` is never sent again;
 * - a request the platform accepted for processing is only checked, never sent again, unless Google's one
 *   answer was that the click was too recent;
 * - a send is claimed first (`pending: sending`), so two jobs for one row can't both send.
 */
export type DeliveryStateName =
  | "accepted"
  | "partial"
  | "rejected"
  | "not_sent_policy"
  | "duplicate"
  | "pending"
  | "unknown";

export const SENDING = "sending";
export const PROCESSING = "processing";
export const TOO_RECENT = "too_recent_click";
export const WAITING_FOR_CREDENTIALS = "waiting_for_credentials";
/**
 * A `sending` claim older than a job's time limit belongs to a process that died: the outcome is unknown.
 * Its age is the database's: the claim is stamped, and later read, with the server's clock, so a worker on
 * the Mac and a sweeper on a CI runner agree whatever their own clocks say.
 */
export const CLAIM_EXPIRES_MS = 150_000;

type Tx = Prisma.TransactionClient;

export interface Row {
  conversionEventId: string;
  destination: AdDestinationName;
}

const key = (row: Row) => ({ conversionEventId_destination: row });

/** Lock the row (making it if needed) for the rest of the transaction. */
async function lockRow(tx: Tx, row: Row) {
  await tx.deliveryStatus.createMany({
    data: [{ ...row, state: "pending", reason: "recorded" }],
    skipDuplicates: true,
  });
  await tx.$queryRaw`
    SELECT 1 AS locked FROM delivery_status
    WHERE conversion_event_id = ${row.conversionEventId}::uuid
      AND destination = ${row.destination}::ad_destination
    FOR UPDATE`;
  return tx.deliveryStatus.findUniqueOrThrow({ where: key(row) });
}

/** How long ago the row's claim was stamped, by the database's clock. */
async function claimAgeMs(tx: Tx, row: Row): Promise<number> {
  const [found] = await tx.$queryRaw<{ ms: number }[]>`
    SELECT (EXTRACT(EPOCH FROM clock_timestamp() - updated_at) * 1000)::float8 AS ms
    FROM delivery_status
    WHERE conversion_event_id = ${row.conversionEventId}::uuid
      AND destination = ${row.destination}::ad_destination`;
  return found?.ms ?? Number.POSITIVE_INFINITY;
}

/** The request this row is waiting to hear about, if any. */
async function openRequest(tx: Tx, row: Row) {
  return tx.deliveryAttempt.findFirst({
    where: { ...row, platformRequestId: { not: null } },
    orderBy: { attemptNumber: "desc" },
  });
}

export type Standing =
  /** Nothing final and nothing in flight: it may be sent (or withheld, or made to wait). */
  | {
      kind: "open";
      attempts: number;
      /**
       * An earlier send got no answer, or its process died: the platform may have it. Until a platform
       * answers for this event, the row stays `unknown` rather than unsent or refused.
       */
      unanswered: boolean;
    }
  | { kind: "final"; state: DeliveryStateName; reason: string | null }
  /** Accepted for processing: only its status is asked. */
  | { kind: "processing"; requestId: string; sentAt: Date }
  /** Another job claimed it a moment ago. */
  | { kind: "busy" };

async function standingOf(tx: Tx, row: Row, _now: Date): Promise<Standing> {
  const status = await lockRow(tx, row);
  const final = { kind: "final" as const, state: status.state, reason: status.reason };
  if (["accepted", "partial", "duplicate", "rejected"].includes(status.state)) return final;
  const request = await openRequest(tx, row);
  // A request whose answer said "rejected" is over; the row is only still open if it may be sent again
  // (a click that was too recent).
  const closed =
    (status.state === "pending" || status.state === "unknown") &&
    request?.platformRequestId &&
    (await tx.deliveryCheck.count({
      where: { ...row, platformRequestId: request.platformRequestId, state: "rejected" },
    })) > 0;
  if (request?.platformRequestId && !closed) {
    return status.state === "pending"
      ? { kind: "processing", requestId: request.platformRequestId, sentAt: request.startedAt }
      : final;
  }
  if (status.reason === SENDING && (await claimAgeMs(tx, row)) < CLAIM_EXPIRES_MS) {
    return { kind: "busy" };
  }
  const attempts = await tx.deliveryAttempt.count({ where: row });
  const unanswered =
    // A claim a dead process left behind, or a send with no answer.
    status.reason === SENDING ||
    status.state === "unknown" ||
    (await tx.deliveryAttempt.count({
      where: { ...row, status: "unknown", mode: { not: "validate_only" } },
    })) > 0;
  return { kind: "open", attempts, unanswered };
}

export type ReopenOutcome =
  | { reopened: true; was: DeliveryStateName; reason: string | null }
  | { reopened: false; why: string };

/**
 * The "replay after the fix" path (PLAN Phase 11): open a `rejected` row (or, when asked, an `unknown` one
 * that no platform request is waiting on) so it can be sent again under the same event ID. Runs in the
 * caller's transaction, together with the job that sends it, under the row lock: a second call finds the
 * row `pending` and does nothing.
 */
export async function reopenRow(
  tx: Tx,
  row: Row,
  from: readonly ("rejected" | "unknown")[],
  now: Date,
): Promise<ReopenOutcome> {
  const status = await lockRow(tx, row);
  const { state, reason } = status;
  if (!(from as readonly string[]).includes(state)) {
    return { reopened: false, why: `the row is ${state}` };
  }
  const request = await openRequest(tx, row);
  if (request?.platformRequestId) {
    const refused = await tx.deliveryCheck.count({
      where: { ...row, platformRequestId: request.platformRequestId, state: "rejected" },
    });
    // Accepted for processing and never answered "rejected": it may be recorded there.
    if (refused === 0) {
      return { reopened: false, why: "the platform accepted a request and never refused it" };
    }
  }
  // An unanswered send stays visible: `unknown` is open, and a policy can't call it unsent.
  const next = state === "unknown" ? "unknown" : "pending";
  await tx.deliveryStatus.update({
    where: key(row),
    data: { state: next, reason: `reopened: ${reason}`, ruleVersion: null, updatedAt: now },
  });
  return { reopened: true, was: state, reason };
}

export function createLedger(
  prisma: PrismaClient,
  transaction?: { timeout: number; maxWait: number },
) {
  const run = <T>(work: (tx: Tx) => Promise<T>) =>
    withSpan("db.transaction ledger", {}, () => prisma.$transaction(work, transaction));

  async function setStatus(
    tx: Tx,
    row: Row,
    state: DeliveryStateName,
    reason: string | null,
    now: Date,
    ruleVersion: string | null = null,
  ) {
    await tx.deliveryStatus.update({
      where: key(row),
      data: { state, reason, ruleVersion, updatedAt: now },
    });
  }

  return {
    standing: (row: Row, now: Date) => run((tx) => standingOf(tx, row, now)),

    /** Take the row for one send. Anything but `open` means: don't send. */
    claim: (row: Row, now: Date) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, now);
        if (standing.kind === "open") {
          await setStatus(tx, row, standing.unanswered ? "unknown" : "pending", SENDING, now);
          // The claim's time is the database's, not this worker's (see CLAIM_EXPIRES_MS).
          await tx.$executeRaw`
            UPDATE delivery_status SET updated_at = clock_timestamp()
            WHERE conversion_event_id = ${row.conversionEventId}::uuid
              AND destination = ${row.destination}::ad_destination`;
        }
        return standing;
      }),

    /**
     * Withheld by policy. A row with a send that got no answer stays `unknown` (it may have arrived); only
     * the reason says why it wasn't tried again.
     */
    withhold: (row: Row, reason: string, now: Date, ruleVersion = ROUTING_RULE_VERSION) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, now);
        if (standing.kind !== "open") return standing;
        if (standing.unanswered) {
          await setStatus(tx, row, "unknown", `unknown; retry withheld: ${reason}`, now);
        } else {
          await setStatus(tx, row, "not_sent_policy", reason, now, ruleVersion);
        }
        return standing;
      }),

    /** Leave an open row waiting. */
    hold: (row: Row, reason: string, now: Date) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, now);
        if (standing.kind !== "open") return standing;
        // An unanswered send stays unknown while the row waits, so nothing later calls it unsent.
        if (standing.unanswered) {
          await setStatus(tx, row, "unknown", `unknown; waiting: ${reason}`, now);
        } else await setStatus(tx, row, "pending", reason, now);
        return standing;
      }),

    /**
     * End a row the caller has claimed without an attempt: refused by local validation before anything was
     * sent, or given up after 24 hours without an answer.
     */
    close: (row: Row, state: "rejected" | "unknown", reason: string, now: Date) =>
      run(async (tx) => {
        await lockRow(tx, row);
        await setStatus(tx, row, state, reason, now);
      }),

    /**
     * End a claim whose send never left (no access token). `unanswered` is what the claim said: a row an
     * earlier send may have delivered stays `unknown`.
     */
    release: (
      row: Row,
      next: "pending" | "rejected",
      reason: string,
      unanswered: boolean,
      now: Date,
    ) =>
      run(async (tx) => {
        await lockRow(tx, row);
        const state = unanswered ? "unknown" : next;
        await setStatus(tx, row, state, reason, now);
        return state;
      }),

    /** One send, and the state it leaves the row in, together. */
    attempt: (
      row: Row,
      attempt: {
        attemptNumber: number;
        mode: "validate_only" | "test_event" | "ingest";
        request: unknown;
        response: unknown;
        httpStatus: number | null;
        status: Exclude<DeliveryStateName, "not_sent_policy">;
        errorClass?: string | null;
        platformRequestId?: string | null;
        startedAt: Date;
        finishedAt: Date;
      },
      next: { state: DeliveryStateName; reason: string | null },
    ) =>
      run(async (tx) => {
        await lockRow(tx, row);
        const { request, response, ...rest } = attempt;
        await tx.deliveryAttempt.create({
          data: {
            ...row,
            ...rest,
            requestRedacted: request as Prisma.InputJsonValue,
            response: (response ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          },
        });
        await setStatus(tx, row, next.state, next.reason, attempt.finishedAt);
      }),

    /** One status answer. The row changes only while it still waits on this request. */
    check: (
      row: Row,
      check: {
        platformRequestId: string;
        checkNumber: number;
        httpStatus: number | null;
        requestStatus: string | null;
        state: Exclude<DeliveryStateName, "not_sent_policy">;
        response: unknown;
        checkedAt: Date;
      },
      next: { state: DeliveryStateName; reason: string | null },
    ) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, check.checkedAt);
        const { response, ...rest } = check;
        await tx.deliveryCheck.create({
          data: {
            ...row,
            ...rest,
            response: (response ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          },
        });
        const waiting =
          standing.kind === "processing" && standing.requestId === check.platformRequestId;
        if (waiting) await setStatus(tx, row, next.state, next.reason, check.checkedAt);
        return waiting;
      }),
  };
}

export type Ledger = ReturnType<typeof createLedger>;

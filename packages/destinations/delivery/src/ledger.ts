import { type AdDestinationName, ROUTING_RULE_VERSION } from "@repo/core";
import { Prisma, type PrismaClient } from "@repo/db";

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
/** A `sending` claim older than a job's time limit belongs to a process that died: the outcome is unknown. */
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

/** The request this row is waiting to hear about, if any. */
async function openRequest(tx: Tx, row: Row) {
  return tx.deliveryAttempt.findFirst({
    where: { ...row, platformRequestId: { not: null } },
    orderBy: { attemptNumber: "desc" },
  });
}

export type Standing =
  /** Nothing final and nothing in flight: it may be sent (or withheld, or made to wait). */
  | { kind: "open"; attempts: number }
  | { kind: "final"; state: DeliveryStateName; reason: string | null }
  /** Accepted for processing: only its status is asked. */
  | { kind: "processing"; requestId: string; sentAt: Date }
  /** Another job claimed it a moment ago. */
  | { kind: "busy" };

async function standingOf(tx: Tx, row: Row, now: Date): Promise<Standing> {
  const status = await lockRow(tx, row);
  const final = { kind: "final" as const, state: status.state, reason: status.reason };
  if (["accepted", "partial", "duplicate", "rejected"].includes(status.state)) return final;
  const request = await openRequest(tx, row);
  // A request whose answer said "rejected" is over; the row is only still open if it may be sent again
  // (a click that was too recent).
  const closed =
    status.state === "pending" &&
    request?.platformRequestId &&
    (await tx.deliveryCheck.count({
      where: { ...row, platformRequestId: request.platformRequestId, state: "rejected" },
    })) > 0;
  if (request?.platformRequestId && !closed) {
    return status.state === "pending"
      ? { kind: "processing", requestId: request.platformRequestId, sentAt: request.startedAt }
      : final;
  }
  if (status.reason === SENDING && now.getTime() - status.updatedAt.getTime() < CLAIM_EXPIRES_MS) {
    return { kind: "busy" };
  }
  const attempts = await tx.deliveryAttempt.count({ where: row });
  return { kind: "open", attempts };
}

export function createLedger(
  prisma: PrismaClient,
  transaction?: { timeout: number; maxWait: number },
) {
  const run = <T>(work: (tx: Tx) => Promise<T>) => prisma.$transaction(work, transaction);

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
        if (standing.kind === "open") await setStatus(tx, row, "pending", SENDING, now);
        return standing;
      }),

    /**
     * Withheld by policy. A row with a send that got no answer stays `unknown` (it may have arrived); only
     * the reason says why it wasn't tried again.
     */
    withhold: (row: Row, reason: string, now: Date) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, now);
        if (standing.kind !== "open") return standing;
        const unanswered = await tx.deliveryAttempt.count({
          where: { ...row, status: "unknown" },
        });
        if (unanswered > 0) {
          await setStatus(tx, row, "unknown", `unknown; retry withheld: ${reason}`, now);
        } else {
          await setStatus(tx, row, "not_sent_policy", reason, now, ROUTING_RULE_VERSION);
        }
        return standing;
      }),

    /** Leave an open row waiting. */
    hold: (row: Row, reason: string, now: Date) =>
      run(async (tx) => {
        const standing = await standingOf(tx, row, now);
        if (standing.kind === "open") await setStatus(tx, row, "pending", reason, now);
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

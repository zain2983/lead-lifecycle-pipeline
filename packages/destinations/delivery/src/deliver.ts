import {
  type AdDestinationName,
  DISPOSITION_RULE_VERSION,
  type ErrorClass,
  isRetryable,
  platformEventName,
  RETRY_POLICY,
  type RouteDecision,
  routeToDestination,
} from "@repo/core";
import type { ConversionEvent, Lead, Site } from "@repo/db";
import {
  classifyGoogleProcessingReason,
  describeOutcome,
  GoogleAuthError,
  type GoogleConversion,
  type IngestOutcome,
  nextPollDelaySeconds,
  onlyTooRecentClick,
  redactIngestRequest,
  type StatusOutcome,
  scrubGoogleResponse,
} from "@repo/dest-google-datamanager";
import { buildMetaEvent, redactMetaRequest, scrubMetaResponse } from "@repo/dest-meta-capi";
import {
  buildApplyRequest,
  MicrosoftAuthError,
  microsoftGoalName,
  redactMicrosoftRequest,
  scrubMicrosoftResponse,
} from "@repo/dest-microsoft-ads";
import {
  buildTikTokEvent,
  redactTikTokRequest,
  scrubTikTokResponse,
  TIKTOK_DEDUP_WINDOW_MS,
} from "@repo/dest-tiktok-events";
import {
  CONVERSION_GOOGLE_QUEUE,
  CONVERSION_META_QUEUE,
  CONVERSION_MICROSOFT_QUEUE,
  CONVERSION_TIKTOK_QUEUE,
} from "@repo/queue";
import { annotate, withSpan } from "@repo/telemetry";
import { crmClicksFor } from "./crm-clicks.ts";
import type {
  DeliveryDeps,
  GoogleDelivery,
  MetaDelivery,
  MicrosoftDelivery,
  TikTokDelivery,
} from "./deps.ts";
import { destinationRef, microsoftDestinationRef } from "./destination-ref.ts";
import { type LeadFacts, leadFacts, siteSendsTo } from "./facts.ts";
import { pollJob, sendJob } from "./jobs.ts";
import {
  createLedger,
  type Ledger,
  PROCESSING,
  type Row,
  type Standing,
  TOO_RECENT,
  WAITING_FOR_CREDENTIALS,
} from "./ledger.ts";
import { isRepeatSubmission } from "./repeat.ts";

/** Thrown so pg-boss retries the job: the outcome was unknown, or the platform said to try again. */
export class RetryableDeliveryError extends Error {
  override name = "RetryableDeliveryError";
  constructor(
    message: string,
    readonly errorClass?: ErrorClass,
    /** The platform's `Retry-After`: the queue retries no sooner (queue/settle.ts). */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** Sends allowed for one row while the platform keeps answering `retry_later`, and the wait between. */
export const MAX_DEFERRALS = 8;
export const DEFER_MS = 6 * 60 * 60_000;

export const QUEUE_OF: Record<AdDestinationName, string> = {
  google: CONVERSION_GOOGLE_QUEUE,
  meta: CONVERSION_META_QUEUE,
  microsoft: CONVERSION_MICROSOFT_QUEUE,
  tiktok: CONVERSION_TIKTOK_QUEUE,
};

/** Optional destinations: without credentials their events are withheld, not left waiting (ADR 0016). */
const OFF_UNLESS_CONFIGURED: readonly AdDestinationName[] = ["microsoft", "tiktok"];

/**
 * Whether this site sends to a destination, and this process is set up for it. Google and Meta without
 * credentials still count: their events wait for them (ADR 0016).
 */
export function sendsTo(
  deps: DeliveryDeps,
  site: Site,
  destination: AdDestinationName,
  action: ConversionEvent["action"],
): boolean {
  // With credentials but no conversion action of that name, the account isn't set up for this event.
  const actionMissing =
    destination === "google" &&
    deps.google !== undefined &&
    !deps.google.conversionActionIds.has(platformEventName("google", action, site.sensitive));
  return (
    siteSendsTo(site, destination) &&
    !actionMissing &&
    !(OFF_UNLESS_CONFIGURED.includes(destination) && !deps[destination])
  );
}

/** How often a row without credentials is looked at again. */
export const CREDENTIAL_RECHECK_MS = 60 * 60_000;
/** Sends allowed for one row when Google keeps answering that the click is too recent. */
export const MAX_TOO_RECENT_SENDS = 3;
const TOO_RECENT_WAIT_MS = 6 * 60 * 60_000;

export type DeliveryResult = { state: string; reason?: string | null };

interface Context {
  deps: DeliveryDeps;
  ledger: Ledger;
  row: Row;
  event: ConversionEvent;
  lead: Lead;
  site: Site;
  facts: LeadFacts;
  decision: Extract<RouteDecision, { outcome: "send" }>;
  attempts: number;
  /** An earlier send of this row may have arrived (ledger.ts). */
  unanswered: boolean;
  now: () => Date;
}

type Next = {
  state: "pending" | "rejected" | "duplicate" | "unknown";
  reason: string;
};

/** What a send that didn't succeed leaves behind, decided by its error class alone (core/errors.ts). */
function afterFailure(
  context: Context,
  outcome: { status: "rejected" | "unknown"; errorClass: ErrorClass; reason: string },
): { next: Next; retry: "now" | "later" | "never" } {
  const { errorClass, reason } = outcome;
  if (errorClass === "duplicate") {
    return { next: { state: "duplicate", reason }, retry: "never" };
  }
  const retry = RETRY_POLICY[errorClass];
  if (outcome.status === "unknown") return { next: { state: "unknown", reason }, retry };
  const labelled = `${errorClass}: ${reason}`;
  if (retry !== "never") {
    return {
      next: { state: context.unanswered ? "unknown" : "pending", reason: labelled },
      retry,
    };
  }
  // A refused retry says nothing about the unanswered send, unless it is the data that is refused.
  if (context.unanswered && errorClass !== "bad_data") {
    return { next: { state: "unknown", reason: `unknown; retry refused: ${labelled}` }, retry };
  }
  return { next: { state: "rejected", reason }, retry };
}

/** After the ledger is written: schedule the late retry, or throw for the queue's own. */
async function retryAs(
  context: Context,
  retry: "now" | "later" | "never",
  errorClass: ErrorClass,
  message: string,
  retryAfterMs?: number,
): Promise<void> {
  if (retry === "now") throw new RetryableDeliveryError(message, errorClass, retryAfterMs);
  if (retry !== "later") return;
  const { deps, row, ledger, now } = context;
  const deferred = await deps.prisma.deliveryAttempt.count({
    where: { ...row, errorClass: "retry_later" },
  });
  if (deferred >= MAX_DEFERRALS) {
    await ledger.close(
      row,
      context.unanswered ? "unknown" : "rejected",
      `retry_later ${deferred} times, given up: ${message}`,
      now(),
    );
    return;
  }
  const wait = Math.max(DEFER_MS, retryAfterMs ?? 0);
  await deps.schedule(
    sendJob(QUEUE_OF[row.destination], row.conversionEventId, new Date(now().getTime() + wait)),
  );
}

/** Follow what the ledger already says instead of sending. */
async function settled(
  deps: DeliveryDeps,
  row: Row,
  standing: Exclude<Standing, { kind: "open" }>,
): Promise<DeliveryResult> {
  if (standing.kind === "busy") {
    throw new RetryableDeliveryError("another job is sending this row");
  }
  if (standing.kind === "processing") {
    // The poll may never have been scheduled (a crash after the send). Same ID, so never twice.
    const delay = nextPollDelaySeconds(1, 0) as number;
    await deps.schedule(
      pollJob(
        QUEUE_OF[row.destination],
        {
          conversionEventId: row.conversionEventId,
          requestId: standing.requestId,
          poll: 1,
          sentAt: standing.sentAt.toISOString(),
        },
        new Date(standing.sentAt.getTime() + delay * 1000),
      ),
    );
    return { state: "pending", reason: PROCESSING };
  }
  return { state: standing.state, reason: standing.reason };
}

/** Route one recorded event to one destination, and send it if the policy says so. */
export function deliver(
  deps: DeliveryDeps,
  destination: AdDestinationName,
  conversionEventId: string,
): Promise<DeliveryResult> {
  return withSpan(
    "delivery.deliver",
    { destination, "conversion_event.id": conversionEventId },
    async () => {
      const result = await deliverOnce(deps, destination, conversionEventId);
      annotate({ "delivery.state": result.state, "delivery.reason": result.reason });
      return result;
    },
  );
}

async function deliverOnce(
  deps: DeliveryDeps,
  destination: AdDestinationName,
  conversionEventId: string,
): Promise<DeliveryResult> {
  const { prisma } = deps;
  const now = deps.now ?? (() => new Date());
  const ledger = createLedger(prisma, deps.transaction);
  const row: Row = { conversionEventId, destination };
  const found = await prisma.conversionEvent.findUnique({
    where: { id: conversionEventId },
    include: { lead: { include: { site: true } } },
  });
  if (!found) return { state: "skipped", reason: "conversion_event_not_found" };
  const { lead: withSite, ...event } = found;
  const { site, ...lead } = withSite;

  const standing = await ledger.standing(row, now());
  if (standing.kind !== "open") return settled(deps, row, standing);
  const withheld = async (reason: string, ruleVersion?: string) => {
    await ledger.withhold(row, reason, now(), ruleVersion);
    return { state: "not_sent_policy", reason };
  };
  if (lead.piiPurgedAt) return withheld("privacy_deleted");
  // A lead being retracted as spam or a test sends nothing more (Phase 12), unless that was rejected.
  const retracted = await prisma.correctionItem.count({
    where: {
      kind: "retract",
      conversionEvent: { leadId: lead.id },
      batch: { OR: [{ decision: null }, { decision: "approved" }] },
    },
  });
  if (retracted > 0) return withheld("lead_retracted", DISPOSITION_RULE_VERSION);
  if (!site) return withheld("destination_not_configured");

  // Settled before HubSpot is read.
  if (!sendsTo(deps, site, destination, event.action)) {
    return withheld("destination_not_configured");
  }
  const contact = await crmClicksFor(deps, event, lead, now());
  const facts = await leadFacts(prisma, lead, contact, now());
  const delivery = deps[destination];
  const websiteEvent = event.action === "lead" && event.recordedBy === "website";
  const decision = await withSpan(
    "routing.decide",
    { destination, action: event.action },
    async (span) => {
      const decided = routeToDestination(destination, {
        site,
        action: event.action,
        destinationConfigured: true,
        websiteEvent,
        repeatSubmission: websiteEvent && (await isRepeatSubmission(prisma, lead, destination)),
        eventTime: event.eventTime,
        now: now(),
        clickIds: facts.clickIds,
        clickIdsNotKept: facts.clickIdsNotKept,
        clickAt: facts.clickAt[destination],
        clickNotAfter: facts.clickNotAfter,
        consent: facts.consent,
        // The pipeline stores no IP address.
        hasClientIp: false,
      });
      span.setAttributes({
        "routing.outcome": decided.outcome,
        ...("reason" in decided ? { "routing.reason": decided.reason } : {}),
      });
      return decided;
    },
  );
  if (decision.outcome === "withhold") return withheld(decision.reason);

  /** The row stays `unknown`: only the reason says why it isn't tried again. */
  async function withheldUnanswered(reason: string) {
    await ledger.withhold(row, reason, now());
    return { state: "unknown", reason: `unknown; retry withheld: ${reason}` };
  }

  const later = async (reason: string, until: Date) => {
    await ledger.hold(row, reason, now());
    await deps.schedule(sendJob(QUEUE_OF[destination], conversionEventId, until));
    return { state: "pending", reason };
  };
  if (decision.outcome === "wait") return later(decision.reason, decision.until);
  if (!delivery) {
    return later(WAITING_FOR_CREDENTIALS, new Date(now().getTime() + CREDENTIAL_RECHECK_MS));
  }

  // TikTok drops a repeat for 48 hours only: after that, an unanswered send could count twice.
  if (destination === "tiktok" && standing.unanswered) {
    const first = await prisma.deliveryAttempt.findFirst({
      where: { ...row },
      orderBy: { attemptNumber: "asc" },
    });
    if (first && now().getTime() - first.startedAt.getTime() >= TIKTOK_DEDUP_WINDOW_MS) {
      return withheldUnanswered("dedup_window_passed");
    }
  }

  const claim = await withSpan("ledger.claim", { destination }, () => ledger.claim(row, now()));
  if (claim.kind !== "open") return settled(deps, row, claim);
  const context: Context = {
    deps,
    ledger,
    row,
    event,
    lead,
    site,
    facts,
    decision,
    attempts: claim.attempts,
    unanswered: claim.unanswered,
    now,
  };
  switch (destination) {
    case "google":
      return sendGoogle(context, delivery as GoogleDelivery);
    case "meta":
      return sendMeta(context, delivery as MetaDelivery);
    case "microsoft":
      return sendMicrosoft(context, delivery as MicrosoftDelivery);
    case "tiktok":
      return sendTikTok(context, delivery as TikTokDelivery);
  }
}

/** The lead's hashes made by one destination's rules. */
async function hashesFor({ deps, lead }: Context, normalizedFor: "meta" | "tiktok") {
  const hashes = await deps.prisma.identifier.findMany({
    where: { leadId: lead.id, normalizedFor },
    orderBy: { id: "asc" },
  });
  return (type: "email" | "phone") => hashes.filter((h) => h.type === type).map((h) => h.sha256);
}

const pageUrlOf = ({ lead, facts }: Context) =>
  (lead.submission as { pageUrl?: string } | null)?.pageUrl ?? facts.landingUrl;

/** Our own check refused it before anything was sent. */
async function refusedLocally({ ledger, row, now }: Context, problems: readonly string[]) {
  const reason = `local_validation: ${problems.join("; ")}`;
  await ledger.close(row, "rejected", reason, now());
  return { state: "rejected", reason };
}

/** Record the one answered request of a platform that answers at once, and say what follows. */
async function recordSend(
  context: Context,
  mode: "test_event" | "ingest",
  startedAt: Date,
  sent: {
    request: object;
    response: unknown;
    httpStatus: number | null;
    retryAfterMs?: number;
  } & (
    | { status: "accepted" }
    | { status: "partial"; reason: string }
    | { status: "rejected" | "unknown"; errorClass: ErrorClass; reason: string }
  ),
): Promise<DeliveryResult> {
  const { ledger, row, now } = context;
  const failure = sent.status === "rejected" || sent.status === "unknown" ? sent : null;
  const decided = failure ? afterFailure(context, failure) : null;
  const next = decided
    ? decided.next
    : {
        state: sent.status as "accepted" | "partial",
        reason: "reason" in sent ? sent.reason : null,
      };
  await ledger.attempt(
    row,
    {
      attemptNumber: context.attempts + 1,
      mode,
      request: sent.request,
      response: sent.response,
      httpStatus: sent.httpStatus,
      // The attempt keeps what the platform answered; the row keeps what we know of the event.
      status: decided?.next.state === "duplicate" ? "duplicate" : sent.status,
      errorClass: failure?.errorClass ?? null,
      startedAt,
      finishedAt: now(),
    },
    next,
  );
  if (failure && decided) {
    await retryAs(
      context,
      decided.retry,
      failure.errorClass,
      `${row.destination}: ${failure.reason}`,
      sent.retryAfterMs,
    );
  }
  return next;
}

/** The call to a destination's API, as a client span. IDs and the answer's status only. */
function sendSpan<T extends { status?: string; httpStatus?: number | null }>(
  destination: AdDestinationName,
  { row }: Context,
  call: () => Promise<T>,
): Promise<T> {
  return withSpan(
    `destination.send ${destination}`,
    { destination, "conversion_event.id": row.conversionEventId },
    async (span) => {
      const outcome = await call();
      span.setAttributes({
        "destination.status": outcome.status,
        "http.response.status_code": outcome.httpStatus ?? undefined,
      } as Record<string, string | number>);
      return outcome;
    },
    { kind: "client" },
  );
}

async function sendMeta(context: Context, meta: MetaDelivery): Promise<DeliveryResult> {
  const { event, site, facts, decision, now } = context;
  const of = await hashesFor(context, "meta");
  const websiteEvent = event.action === "lead" && event.recordedBy === "website";
  const built = buildMetaEvent({
    eventId: event.eventId,
    action: event.action,
    sensitive: site.sensitive,
    websiteEvent,
    eventTime: event.eventTime,
    value: event.value === null ? null : Number(event.value),
    limitedDataUse: decision.limitedDataUse,
    eventSourceUrl: pageUrlOf(context),
    user: {
      emailSha256: of("email"),
      phoneSha256: of("phone"),
      fbc: facts.clickIds.fbc,
      fbclid: facts.clickIds.fbclid,
      fbclidSeenAt: facts.fbclidSeenAt,
      fbp: facts.fbp,
      clientUserAgent: facts.userAgent,
    },
  });
  if (!built.ok) return refusedLocally(context, built.problems);
  const startedAt = now();
  const outcome = await sendSpan("meta", context, () => meta.client.send([built.event]));
  return recordSend(context, "test_event", startedAt, {
    ...outcome,
    request: { endpoint: new URL(meta.client.url).origin, ...redactMetaRequest(outcome.request) },
    response: scrubMetaResponse(outcome.response, outcome.request),
  });
}

async function sendMicrosoft(
  context: Context,
  microsoft: MicrosoftDelivery,
): Promise<DeliveryResult> {
  const { ledger, row, event, site, facts, now } = context;
  const built = buildApplyRequest(
    {
      action: event.action,
      sensitive: site.sensitive,
      eventTime: event.eventTime,
      value: event.value === null ? null : Number(event.value),
      msclkid: facts.clickIds.msclkid,
    },
    now(),
  );
  if (!built.ok) return refusedLocally(context, built.problems);
  const startedAt = now();
  let outcome: Awaited<ReturnType<typeof microsoft.client.apply>>;
  try {
    outcome = await sendSpan("microsoft", context, () => microsoft.client.apply(built.request));
  } catch (error) {
    if (!(error instanceof MicrosoftAuthError)) throw error;
    // No access token, so the request never left.
    const retry = isRetryable(error.errorClass);
    const reason = `${error.errorClass}: ${error.message}`;
    const state = await ledger.release(
      row,
      retry ? "pending" : "rejected",
      reason,
      context.unanswered,
      now(),
    );
    if (retry) {
      const { message, errorClass, retryAfterMs } = error;
      throw new RetryableDeliveryError(`microsoft: ${message}`, errorClass, retryAfterMs);
    }
    return { state, reason };
  }
  if (outcome.status === "invalid") return refusedLocally(context, outcome.problems);
  const goal = microsoftGoalName(event.action, site.sensitive);
  return recordSend(context, "ingest", startedAt, {
    ...outcome,
    request: {
      endpoint: new URL(microsoft.client.url).origin,
      destinationRef: microsoftDestinationRef(microsoft.customerAccountId, goal),
      ...redactMicrosoftRequest(outcome.request),
    },
    response: scrubMicrosoftResponse(outcome.response, outcome.request),
  });
}

async function sendTikTok(context: Context, tiktok: TikTokDelivery): Promise<DeliveryResult> {
  const { event, site, facts, now } = context;
  const of = await hashesFor(context, "tiktok");
  const built = buildTikTokEvent({
    eventId: event.eventId,
    action: event.action,
    sensitive: site.sensitive,
    websiteEvent: event.action === "lead" && event.recordedBy === "website",
    eventTime: event.eventTime,
    value: event.value === null ? null : Number(event.value),
    pageUrl: pageUrlOf(context),
    user: {
      ttclid: facts.clickIds.ttclid,
      emailSha256: of("email"),
      phoneSha256: of("phone"),
      userAgent: facts.userAgent,
    },
  });
  if (!built.ok) return refusedLocally(context, built.problems);
  const startedAt = now();
  const outcome = await sendSpan("tiktok", context, () => tiktok.client.send([built.event]));
  if (outcome.status === "invalid") return refusedLocally(context, outcome.problems);
  return recordSend(context, "test_event", startedAt, {
    ...outcome,
    request: {
      endpoint: new URL(tiktok.client.url).origin,
      ...redactTikTokRequest(outcome.request),
    },
    response: scrubTikTokResponse(outcome.response, outcome.request),
  });
}

async function sendGoogle(context: Context, google: GoogleDelivery): Promise<DeliveryResult> {
  const { ledger, deps, row, event, site, facts, decision, now } = context;
  const name = platformEventName("google", event.action, site.sensitive);
  const destination = {
    loginAccountId: google.loginAccountId,
    operatingAccountId: google.operatingAccountId,
    conversionActionId: google.conversionActionIds.get(name) as string,
  };
  const conversion: GoogleConversion = {
    eventId: event.eventId,
    eventTime: event.eventTime,
    value: event.value === null ? null : Number(event.value),
    clickIds: facts.clickIds,
    consent: decision.consent,
  };
  let attemptNumber = context.attempts;

  /** Record one answered request; says whether to go on. */
  const record = async (
    mode: "validate_only" | "ingest",
    outcome: Exclude<IngestOutcome, { status: "invalid" }>,
    startedAt: Date,
  ) => {
    const failure = outcome.status === "unknown" || outcome.status === "rejected" ? outcome : null;
    const decided = failure ? afterFailure(context, failure) : null;
    let next: { state: Next["state"]; reason: string } = decided?.next ?? {
      state: "pending",
      reason: outcome.status === "processing" ? PROCESSING : "sending",
    };
    if (mode === "validate_only" && failure?.status === "unknown" && !context.unanswered) {
      // Nothing is ingested by a validation, so nothing about the delivery is unknown.
      next = { state: "pending", reason: `validate_only unanswered: ${failure.reason}` };
    }
    if (!failure && context.unanswered && mode === "validate_only") {
      next = { state: "unknown", reason: "sending" };
    }
    attemptNumber++;
    await ledger.attempt(
      row,
      {
        attemptNumber,
        mode,
        request: {
          ...redactIngestRequest(outcome.request),
          destinationRef: destinationRef(destination),
        },
        response: scrubGoogleResponse(outcome.response, outcome.request),
        httpStatus: outcome.httpStatus,
        // A passed validation or an accepted request is not a delivery.
        status: !failure
          ? "pending"
          : decided?.next.state === "duplicate"
            ? "duplicate"
            : failure.status,
        errorClass: "errorClass" in outcome ? outcome.errorClass : null,
        platformRequestId: outcome.status === "processing" ? outcome.requestId : null,
        startedAt,
        finishedAt: now(),
      },
      next,
    );
    if (failure && decided) {
      await retryAs(
        context,
        decided.retry,
        failure.errorClass,
        `google ${mode}: ${failure.reason}`,
        outcome.retryAfterMs,
      );
    }
    return { failed: failure !== null, next };
  };
  /** No access token, so the request never left. */
  const ingestOnce = async (validateOnly: boolean) => {
    try {
      return await sendSpan("google", context, () =>
        google.client.ingest(destination, [conversion], { validateOnly }),
      );
    } catch (error) {
      if (!(error instanceof GoogleAuthError)) throw error;
      const retry = isRetryable(error.errorClass);
      const reason = `${error.errorClass}: ${error.message}`;
      const state = await ledger.release(
        row,
        retry ? "pending" : "rejected",
        reason,
        context.unanswered,
        now(),
      );
      if (retry) {
        const { message, errorClass, retryAfterMs } = error;
        throw new RetryableDeliveryError(`google: ${message}`, errorClass, retryAfterMs);
      }
      return { status: "no_token" as const, next: { state, reason } };
    }
  };
  const refusedHere = async (outcome: Extract<IngestOutcome, { status: "invalid" }>) => {
    const reason = `local_validation: ${outcome.problems.map((p) => p.problem).join("; ")}`;
    await ledger.close(row, "rejected", reason, now());
    return { state: "rejected", reason };
  };

  let startedAt = now();
  const validation = await ingestOnce(true);
  if (validation.status === "no_token") return validation.next;
  if (validation.status === "invalid") return refusedHere(validation);
  const validated = await record("validate_only", validation, startedAt);
  if (validated.failed) return validated.next;

  startedAt = now();
  const ingest = await ingestOnce(false);
  if (ingest.status === "no_token") return ingest.next;
  if (ingest.status === "invalid") return refusedHere(ingest);
  const sent = await record("ingest", ingest, startedAt);
  if (ingest.status === "processing") {
    const delay = nextPollDelaySeconds(1, 0) as number;
    await deps.schedule(
      pollJob(
        QUEUE_OF.google,
        {
          conversionEventId: row.conversionEventId,
          requestId: ingest.requestId,
          poll: 1,
          sentAt: startedAt.toISOString(),
        },
        new Date(startedAt.getTime() + delay * 1000),
      ),
    );
  }
  return sent.next;
}

export interface Poll {
  conversionEventId: string;
  requestId: string;
  poll: number;
  sentAt: string;
}

/** Ask Google what became of an accepted request, and record the answer as it came. */
export async function pollGoogle(deps: DeliveryDeps, job: Poll): Promise<DeliveryResult> {
  const now = deps.now ?? (() => new Date());
  const ledger = createLedger(deps.prisma, deps.transaction);
  const row: Row = { conversionEventId: job.conversionEventId, destination: "google" };
  const sentAt = new Date(job.sentAt);
  const elapsed = () => (now().getTime() - sentAt.getTime()) / 1000;
  const standing = await ledger.standing(row, now());
  if (standing.kind !== "processing" || standing.requestId !== job.requestId) {
    return { state: "skipped", reason: "nothing waits on this request" };
  }
  /** Google's `Retry-After`, on a status check or the token it needed. */
  let asked = 0;
  const again = async () => {
    const delay = nextPollDelaySeconds(job.poll + 1, elapsed());
    if (delay === null) return false;
    await deps.schedule(
      pollJob(
        QUEUE_OF.google,
        { ...job, poll: job.poll + 1 },
        new Date(now().getTime() + Math.max(delay * 1000, asked)),
      ),
    );
    return true;
  };
  if (!deps.google) {
    // Without credentials nothing can be asked; look again until the 24 hours are over.
    if (await again()) return { state: "pending", reason: PROCESSING };
  }
  let answer: StatusOutcome | undefined;
  try {
    answer = await deps.google?.client.retrieveStatus(job.requestId);
  } catch (error) {
    // No token: nothing was asked. Poll again until the 24 hours are over.
    if (!(error instanceof GoogleAuthError)) throw error;
    asked = error.retryAfterMs ?? 0;
  }
  asked = answer?.retryAfterMs ?? asked;
  const outcome = answer?.status === "answered" ? answer.outcome : null;

  let next: {
    state: "pending" | "accepted" | "partial" | "rejected" | "duplicate" | "unknown";
    reason: string | null;
  };
  let resendAt: Date | null = null;
  if (!outcome || outcome.state === "pending") {
    next =
      nextPollDelaySeconds(job.poll + 1, elapsed()) === null
        ? { state: "unknown", reason: "no final status after 24 hours" }
        : { state: "pending", reason: PROCESSING };
  } else {
    next = {
      state: outcome.state,
      reason: outcome.state === "accepted" ? null : describeOutcome(outcome),
    };
    const classes = outcome.errors.map((e) => classifyGoogleProcessingReason(e.reason));
    if (outcome.state === "rejected" && classes.length > 0) {
      if (classes.every((c) => c === "duplicate")) {
        next = { state: "duplicate", reason: describeOutcome(outcome) };
      } else if (classes.every(isRetryable)) {
        // Refused for now only: the same transactionId may be sent again, a few times.
        const ingests = await deps.prisma.deliveryAttempt.count({
          where: { ...row, mode: "ingest" },
        });
        if (ingests < MAX_TOO_RECENT_SENDS) {
          next = {
            state: "pending",
            reason: onlyTooRecentClick(outcome)
              ? TOO_RECENT
              : `retry_later: ${describeOutcome(outcome)}`,
          };
          resendAt = new Date(now().getTime() + TOO_RECENT_WAIT_MS);
        }
      }
    }
  }
  if (answer) {
    await ledger.check(
      row,
      {
        platformRequestId: job.requestId,
        checkNumber: job.poll,
        httpStatus: answer.httpStatus,
        requestStatus: outcome?.requestStatus ?? null,
        state: resendAt ? "rejected" : next.state,
        response: scrubGoogleResponse(answer.response),
        checkedAt: now(),
      },
      next,
    );
  } else if (next.state === "unknown") {
    await ledger.close(row, "unknown", next.reason as string, now());
  }
  if (resendAt) {
    await deps.schedule(sendJob(QUEUE_OF.google, job.conversionEventId, resendAt));
  } else if (next.state === "pending") {
    await again();
  }
  return next;
}

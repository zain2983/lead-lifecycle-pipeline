import {
  type AdDestinationName,
  platformEventName,
  type RouteDecision,
  routeToDestination,
} from "@repo/core";
import { getConversionContact, HubSpotNotInstalledError } from "@repo/crm-hubspot";
import type { ConversionEvent, Lead, Site } from "@repo/db";
import {
  describeOutcome,
  type GoogleConversion,
  type IngestOutcome,
  nextPollDelaySeconds,
  onlyTooRecentClick,
  redactIngestRequest,
  scrubGoogleResponse,
} from "@repo/dest-google-datamanager";
import { buildMetaEvent, redactMetaRequest, scrubMetaResponse } from "@repo/dest-meta-capi";
import { CONVERSION_GOOGLE_QUEUE, CONVERSION_META_QUEUE } from "@repo/queue";
import type { DeliveryDeps, GoogleDelivery, MetaDelivery } from "./deps.ts";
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

/** Thrown so pg-boss retries the job: the outcome was unknown, or the platform said to try again. */
export class RetryableDeliveryError extends Error {
  override name = "RetryableDeliveryError";
}

export const QUEUE_OF: Record<AdDestinationName, string> = {
  google: CONVERSION_GOOGLE_QUEUE,
  meta: CONVERSION_META_QUEUE,
};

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
  now: () => Date;
}

const CONFIG_OR_LATER = new Set(["rate_limited", "transient", "auth", "config"]);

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
export async function deliver(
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
  const withheld = async (reason: string) => {
    await ledger.withhold(row, reason, now());
    return { state: "not_sent_policy", reason };
  };
  if (lead.piiPurgedAt) return withheld("privacy_deleted");
  if (!site) return withheld("destination_not_configured");

  let contact = null;
  if (lead.hubspotPortalId && lead.hubspotContactId) {
    try {
      contact = await getConversionContact(
        deps.clientFor(lead.hubspotPortalId),
        lead.hubspotContactId,
      );
    } catch (error) {
      if (!(error instanceof HubSpotNotInstalledError)) throw error;
    }
  }
  const facts = await leadFacts(prisma, lead, contact, now());
  const delivery = destination === "google" ? deps.google : deps.meta;
  // With credentials but no conversion action of that name, the account isn't set up for this event.
  const actionMissing =
    destination === "google" &&
    deps.google !== undefined &&
    !deps.google.conversionActionIds.has(platformEventName("google", event.action, site.sensitive));
  const websiteEvent = event.action === "lead" && event.recordedBy === "website";
  const decision = routeToDestination(destination, {
    site,
    destinationConfigured: siteSendsTo(site, destination) && !actionMissing,
    websiteEvent,
    eventTime: event.eventTime,
    now: now(),
    clickIds: facts.clickIds,
    clickAt: facts.clickAt[destination],
    clickNotAfter: facts.clickNotAfter,
    consent: facts.consent,
    // The pipeline stores no IP address.
    hasClientIp: false,
  });
  if (decision.outcome === "withhold") return withheld(decision.reason);

  const later = async (reason: string, until: Date) => {
    await ledger.hold(row, reason, now());
    await deps.schedule(sendJob(QUEUE_OF[destination], conversionEventId, until));
    return { state: "pending", reason };
  };
  if (decision.outcome === "wait") return later(decision.reason, decision.until);
  if (!delivery) {
    return later(WAITING_FOR_CREDENTIALS, new Date(now().getTime() + CREDENTIAL_RECHECK_MS));
  }

  const claim = await ledger.claim(row, now());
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
    now,
  };
  return destination === "google"
    ? sendGoogle(context, delivery as GoogleDelivery)
    : sendMeta(context, delivery as MetaDelivery);
}

async function sendMeta(context: Context, meta: MetaDelivery): Promise<DeliveryResult> {
  const { deps, ledger, row, event, lead, site, facts, decision, now } = context;
  const hashes = await deps.prisma.identifier.findMany({
    where: { leadId: lead.id, normalizedFor: "meta" },
    orderBy: { id: "asc" },
  });
  const of = (type: "email" | "phone") =>
    hashes.filter((h) => h.type === type).map((h) => h.sha256);
  const websiteEvent = event.action === "lead" && event.recordedBy === "website";
  const submission = lead.submission as { pageUrl?: string } | null;
  const built = buildMetaEvent({
    eventId: event.eventId,
    action: event.action,
    sensitive: site.sensitive,
    websiteEvent,
    eventTime: event.eventTime,
    value: event.value === null ? null : Number(event.value),
    limitedDataUse: decision.limitedDataUse,
    eventSourceUrl: submission?.pageUrl ?? facts.landingUrl,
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
  if (!built.ok) {
    const reason = `local_validation: ${built.problems.join("; ")}`;
    await ledger.close(row, "rejected", reason, now());
    return { state: "rejected", reason };
  }
  const startedAt = now();
  const outcome = await meta.client.send([built.event]);
  const retry =
    outcome.status === "unknown" ||
    (outcome.status === "rejected" && CONFIG_OR_LATER.has(outcome.errorClass));
  const reason = outcome.status === "accepted" ? null : outcome.reason;
  const next =
    outcome.status === "rejected" && retry
      ? { state: "pending" as const, reason: `${outcome.errorClass}: ${outcome.reason}` }
      : { state: outcome.status, reason };
  await ledger.attempt(
    row,
    {
      attemptNumber: context.attempts + 1,
      mode: "test_event",
      request: { endpoint: new URL(meta.client.url).origin, ...redactMetaRequest(outcome.request) },
      response: scrubMetaResponse(outcome.response, outcome.request),
      httpStatus: outcome.httpStatus,
      status: outcome.status,
      errorClass: "errorClass" in outcome ? outcome.errorClass : null,
      startedAt,
      finishedAt: now(),
    },
    next,
  );
  if (retry) throw new RetryableDeliveryError(`meta: ${reason}`);
  return next;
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
    const retry =
      outcome.status === "unknown" ||
      (outcome.status === "rejected" && CONFIG_OR_LATER.has(outcome.errorClass));
    const failed = outcome.status === "unknown" || outcome.status === "rejected";
    const next = !failed
      ? {
          state: "pending" as const,
          reason: outcome.status === "processing" ? PROCESSING : "sending",
        }
      : retry && outcome.status === "rejected"
        ? { state: "pending" as const, reason: `${outcome.errorClass}: ${outcome.reason}` }
        : mode === "validate_only" && outcome.status === "unknown"
          ? // Nothing is ingested by a validation, so nothing about the delivery is unknown.
            { state: "pending" as const, reason: `validate_only unanswered: ${outcome.reason}` }
          : { state: outcome.status, reason: outcome.reason };
    attemptNumber++;
    await ledger.attempt(
      row,
      {
        attemptNumber,
        mode,
        request: redactIngestRequest(outcome.request),
        response: scrubGoogleResponse(outcome.response, outcome.request),
        httpStatus: outcome.httpStatus,
        // A passed validation or an accepted request is not a delivery.
        status: failed ? outcome.status : "pending",
        errorClass: "errorClass" in outcome ? outcome.errorClass : null,
        platformRequestId: outcome.status === "processing" ? outcome.requestId : null,
        startedAt,
        finishedAt: now(),
      },
      next,
    );
    if (retry) throw new RetryableDeliveryError(`google ${mode}: ${outcome.reason}`);
    return { failed, next };
  };
  const refusedHere = async (outcome: Extract<IngestOutcome, { status: "invalid" }>) => {
    const reason = `local_validation: ${outcome.problems.map((p) => p.problem).join("; ")}`;
    await ledger.close(row, "rejected", reason, now());
    return { state: "rejected", reason };
  };

  let startedAt = now();
  const validation = await google.client.ingest(destination, [conversion], { validateOnly: true });
  if (validation.status === "invalid") return refusedHere(validation);
  const validated = await record("validate_only", validation, startedAt);
  if (validated.failed) return validated.next;

  startedAt = now();
  const ingest = await google.client.ingest(destination, [conversion], { validateOnly: false });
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
  const again = async () => {
    const delay = nextPollDelaySeconds(job.poll + 1, elapsed());
    if (delay === null) return false;
    await deps.schedule(
      pollJob(
        QUEUE_OF.google,
        { ...job, poll: job.poll + 1 },
        new Date(now().getTime() + delay * 1000),
      ),
    );
    return true;
  };
  if (!deps.google) {
    // Without credentials nothing can be asked; look again until the 24 hours are over.
    if (await again()) return { state: "pending", reason: PROCESSING };
  }
  const answer = await deps.google?.client.retrieveStatus(job.requestId);
  const outcome = answer?.status === "answered" ? answer.outcome : null;

  let next: {
    state: "pending" | "accepted" | "partial" | "rejected" | "unknown";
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
    if (onlyTooRecentClick(outcome)) {
      const ingests = await deps.prisma.deliveryAttempt.count({
        where: { ...row, mode: "ingest" },
      });
      if (ingests < MAX_TOO_RECENT_SENDS) {
        next = { state: "pending", reason: TOO_RECENT };
        resendAt = new Date(now().getTime() + TOO_RECENT_WAIT_MS);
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
        state: next.reason === TOO_RECENT ? "rejected" : next.state,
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

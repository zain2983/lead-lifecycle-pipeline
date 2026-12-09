import { cleanUrl } from "@repo/capture";
import { adIdentifiersAllowed, deterministicJobId } from "@repo/core";
import { Prisma, type PrismaClient, type Site } from "@repo/db";
import type { PgBoss } from "@repo/queue";
import { consentFrom, withoutAdIdentifiers } from "../capture/request.ts";
import { sessionValues } from "../capture/session.ts";
import { dailyCapReached, writeLead } from "../lead/record.ts";
import type { TypeformForm } from "./config.ts";
import {
  hiddenFields,
  type LeadAnswers,
  storedCopy,
  type TypeformResponsePayload,
} from "./payload.ts";

export interface TypeformIngestDeps {
  prisma: PrismaClient;
  boss: PgBoss;
  dailyCap: number;
  /** Absent: no form portal is configured, and nothing goes to HubSpot. */
  portalId?: bigint;
  transaction?: { timeout: number; maxWait: number };
  now?: () => Date;
}

export type TypeformOutcome =
  | { outcome: "recorded"; leadId: string; hubspot: "queued" | "not_configured" }
  | { outcome: "already_recorded"; leadId: string }
  | { outcome: "daily_cap" };

/** Not later than `latest`: a time ahead of this server's clock would hide newer consent records. */
const notAfter = (text: string, latest: Date) =>
  new Date(Math.min(new Date(text).getTime(), latest.getTime()));

async function store(
  deps: TypeformIngestDeps,
  site: Site,
  form: TypeformForm,
  payload: TypeformResponsePayload,
  answers: LeadAnswers & { email: string },
): Promise<TypeformOutcome> {
  const { prisma, boss, portalId } = deps;
  const now = deps.now?.() ?? new Date();
  const { form_id: formId, token, hidden, submitted_at, landed_at } = payload.form_response;
  const { capture, eventId } = hiddenFields(hidden);
  const submittedAt = notAfter(submitted_at, now);

  // The question only restricts: a yes never grants what the banner didn't (ADR 0020).
  const refused = answers.consent === "no" || answers.consent === "unreadable";
  const effective = refused
    ? {
        ...capture,
        consent_ad_storage: "denied" as const,
        consent_ad_user_data: "denied" as const,
        consent_ad_personalization: "denied" as const,
      }
    : capture;
  const mayStore =
    effective.consent_ad_storage === "granted" || effective.consent_analytics_storage === "granted";

  // No request headers here are the visitor's: GPC is what the page reported.
  const consent = consentFrom(effective, new Headers());
  const message = site.sensitive ? undefined : answers.message;
  const company = site.sensitive ? undefined : answers.company;

  return prisma.$transaction(async (tx): Promise<TypeformOutcome> => {
    const lock = `typeform:${formId}:${token}`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const seen = await tx.typeformResponse.findUnique({
      where: { formId_token: { formId, token } },
      select: { leadId: true },
    });
    if (seen) return { outcome: "already_recorded", leadId: seen.leadId };
    if (await dailyCapReached(tx, deps.dailyCap, now)) return { outcome: "daily_cap" };

    // The page's event ID, unless it is missing or another submission already took it (a frame that was
    // submitted twice). Then one made from the response, which no pixel will share.
    const free =
      eventId !== undefined && (await tx.lead.count({ where: { browserEventId: eventId } })) === 0;
    const browserEventId = free ? eventId : deterministicJobId(`typeform-event:${formId}:${token}`);

    // The hidden fields are as old as the page: a refusal the session recorded since then counts too.
    const latest = capture.session_id
      ? await tx.consentRecord.findFirst({
          where: { sessionId: capture.session_id, leadId: null },
          orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
        })
      : null;
    const ads = adIdentifiersAllowed(consent.state) && (!latest || adIdentifiersAllowed(latest));
    const allowed = ads ? capture : withoutAdIdentifiers(capture);
    const { page_url: pageUrl, landing_url: landingUrl, ...captured } = allowed;

    const { lead } = await writeLead(tx, boss, {
      site,
      browserEventId,
      sessionId: capture.session_id,
      email: answers.email,
      firstName: answers.first_name,
      lastName: answers.last_name,
      phone: answers.phone,
      companyName: company,
      message,
      submission: {
        ...captured,
        form_provider: "typeform",
        form_id: formId,
        event_id: browserEventId,
        event_id_source: free ? "browser" : "server",
        consent_question: answers.consent,
        email: answers.email,
        first_name: answers.first_name,
        last_name: answers.last_name,
        phone: answers.phone,
        company,
        message,
        landing_url: cleanUrl(landingUrl),
        pageUrl: cleanUrl(pageUrl),
      },
      submittedAt,
      consent,
      // The hidden fields were set when the form was loaded, so a banner change made since then is newer.
      // A refusal in the form is the visitor's latest word.
      consentRecordedAt: refused ? now : landed_at ? notAfter(landed_at, submittedAt) : submittedAt,
      // The user agent of this request is Typeform's, not the visitor's.
      sessionFill: mayStore ? sessionValues(allowed, undefined, null, ads) : undefined,
      portalId,
      upsertDelaySeconds: 0,
      now,
    });
    await tx.typeformResponse.create({
      data: {
        formId,
        token,
        deliveryEventId: payload.event_id,
        leadId: lead.id,
        payload: storedCopy(payload, form, site.sensitive, ads) as Prisma.InputJsonObject,
        receivedAt: now,
      },
    });
    return {
      outcome: "recorded",
      leadId: lead.id,
      hubspot: portalId === undefined ? "not_configured" : "queued",
    };
  }, deps.transaction);
}

/** One response into one lead, in one transaction. Database only: the upsert job does the CRM write. */
export async function ingestTypeformResponse(
  deps: TypeformIngestDeps,
  site: Site,
  form: TypeformForm,
  payload: TypeformResponsePayload,
  answers: LeadAnswers & { email: string },
): Promise<TypeformOutcome> {
  try {
    return await store(deps, site, form, payload, answers);
  } catch (error) {
    // Two responses with one event ID at once: the second meets the unique index.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
      throw error;
    }
    return store(deps, site, form, payload, answers);
  }
}

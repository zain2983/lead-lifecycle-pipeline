import { cleanUrl, UUID_PATTERN } from "@repo/capture";
import { deterministicJobId, isReservedEmail } from "@repo/core";
import { type HubSpotClient, upsertWebFormLead } from "@repo/crm-hubspot";
import { Prisma, type PrismaClient, type Site } from "@repo/db";
import { recordWebsiteLead } from "@repo/delivery";
import { identifiersFor } from "@repo/identity";
import { HUBSPOT_UPSERT_QUEUE, type PgBoss, prismaTxDb } from "@repo/queue";
import { inZone } from "@repo/synthetic";
import { z } from "zod";
import { captureShape, consentFrom, json, optionalText, readJson } from "../capture/request.ts";
import { fillSessionGaps, sessionValues } from "../capture/session.ts";
import { DEMO_SITE_KEYS, ensureDemoSite } from "../capture/sites.ts";
import recordedRun from "./recorded-run.json" with { type: "json" };
import type { TurnstileVerifier } from "./turnstile.ts";

/**
 * `POST /api/lead` (PLAN Phase 9.4).
 *
 * Checks, in order: a bounded JSON body, zod, the reserved-domain guard (synthetic data only: example.com,
 * .org and .net; reserved fictional phone numbers), Turnstile, the daily cap. Then one transaction writes the
 * lead, its consent snapshot, the identifiers, the session gap-fill, the website `lead` conversion event, one
 * send job per destination and, with a form portal configured, the `hubspot-upsert` job, delayed. After the
 * commit the upsert is tried inline for 3 seconds; success deletes the job, anything else leaves it for the
 * sweeper and the local worker. Log lines carry IDs and codes only.
 */

export const INLINE_UPSERT_MS = 3_000;
/** How long the fallback job waits, so it doesn't run beside the inline try. */
export const UPSERT_JOB_DELAY_SECONDS = 30;

const schema = z.object({
  site_key: z.enum(DEMO_SITE_KEYS as [string, ...string[]]),
  form_id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  /** The browser made it at submit. The Pixel `eventID` and the server `event_id`. */
  event_id: z.string().regex(UUID_PATTERN),
  email: z.string().trim().toLowerCase().max(254),
  first_name: z.string().trim().min(1).max(100),
  last_name: optionalText(100),
  phone: optionalText(40),
  company: optionalText(200),
  message: optionalText(2000),
  "cf-turnstile-response": z.string().min(1).max(2048),
  ...captureShape,
});

/** `+1 NNN-555-01NN`: reserved as fictional in every North American area code. */
export function isFictionalPhone(phone: string): boolean {
  return /^\+1\d{3}55501\d{2}$/.test(phone.replace(/[\s().-]/g, ""));
}

export interface HubSpotForm {
  portalId: bigint;
  /**
   * A client whose requests stop when `signal` aborts. Absent: this process has no HubSpot credentials,
   * and the upsert is left to the queue.
   */
  clientFor?: (portalId: bigint, signal: AbortSignal) => HubSpotClient;
}

export interface LeadDeps {
  prisma: PrismaClient;
  boss: PgBoss;
  verifyTurnstile: TurnstileVerifier;
  dailyCap: number;
  /** Absent: no form portal is configured, and nothing goes to HubSpot. */
  hubspot?: HubSpotForm;
  inlineTimeoutMs?: number;
  transaction?: { timeout: number; maxWait: number };
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}

export type HubSpotStep = "upserted" | "queued" | "not_configured";

type Stored =
  | { kind: "recorded"; leadId: string; metaPixelAllowed: boolean; jobId?: string }
  | { kind: "already_recorded"; metaPixelAllowed: boolean }
  | { kind: "daily_cap" };

const defaultLog = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

export async function handleLead(request: Request, deps: LeadDeps): Promise<Response> {
  const log = deps.log ?? defaultLog;
  const read = await readJson(request);
  if (!read.ok) return json(read.status, { status: "rejected", error: read.error });
  const parsed = schema.safeParse(read.body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")))];
    return json(400, { status: "rejected", error: "invalid_request", fields });
  }
  const input = parsed.data;
  // Stricter than the database's rule: HubSpot refuses *.test addresses.
  if (!isReservedEmail(input.email) || input.email.endsWith(".test")) {
    return json(422, { status: "rejected", error: "email_not_reserved" });
  }
  if (input.phone && !isFictionalPhone(input.phone)) {
    return json(422, { status: "rejected", error: "phone_not_reserved" });
  }

  const turnstile = await deps.verifyTurnstile(input["cf-turnstile-response"]);
  if (turnstile.outcome === "failed") {
    return json(403, {
      status: "rejected",
      error: "turnstile_failed",
      error_codes: turnstile.errorCodes,
    });
  }
  if (turnstile.outcome === "unknown") {
    log({ msg: "turnstile unanswered", reason: turnstile.reason });
    return json(503, { status: "unknown", error: "turnstile_unanswered" });
  }

  const now = deps.now?.() ?? new Date();
  const site = await ensureDemoSite(deps.prisma, input.site_key);
  let stored: Stored;
  try {
    stored = await store(deps, site, input, request.headers, now);
  } catch (error) {
    // Two copies of one submission at once: the second insert meets the unique event ID.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
      throw error;
    }
    stored = await store(deps, site, input, request.headers, now);
  }

  if (stored.kind === "daily_cap") {
    return json(200, { status: "daily_cap", daily_cap: deps.dailyCap, recorded_run: recordedRun });
  }
  if (stored.kind === "already_recorded") {
    return json(200, {
      status: "already_recorded",
      event_id: input.event_id,
      meta_pixel_allowed: stored.metaPixelAllowed,
    });
  }
  const hubspot = await inlineUpsert(deps, stored, log);
  log({ msg: "lead recorded", leadId: stored.leadId, site: site.key, hubspot });
  return json(201, {
    status: "recorded",
    event_id: input.event_id,
    meta_pixel_allowed: stored.metaPixelAllowed,
    hubspot,
  });
}

async function store(
  deps: LeadDeps,
  site: Site,
  input: z.infer<typeof schema>,
  headers: Headers,
  now: Date,
): Promise<Stored> {
  const { prisma, boss, hubspot } = deps;
  const {
    "cf-turnstile-response": _token,
    site_key: _site,
    page_url: pageUrl,
    landing_url: landingUrl,
    ...fields
  } = input;
  // A sensitive site's form has no free text, and none is kept if one arrives.
  const message = site.sensitive ? undefined : input.message;
  const company = site.sensitive ? undefined : input.company;
  const submission = {
    ...fields,
    message,
    company,
    landing_url: cleanUrl(landingUrl),
    pageUrl: cleanUrl(pageUrl),
  };
  const consent = consentFrom(input, headers);

  return prisma.$transaction(async (tx): Promise<Stored> => {
    const existing = await tx.lead.findUnique({
      where: { browserEventId: input.event_id },
      select: { conversionEvents: { where: { action: "lead" } } },
    });
    if (existing) {
      const decision = existing.conversionEvents[0]?.routingDecision as {
        meta?: { outcome?: string };
      } | null;
      return { kind: "already_recorded", metaPixelAllowed: decision?.meta?.outcome === "send" };
    }

    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('lead-daily-cap', 0))`;
    const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
    const today = await tx.lead.count({
      where: { source: "web_form", createdAt: { gte: dayStart } },
    });
    if (today >= deps.dailyCap) return { kind: "daily_cap" };

    const lead = await tx.lead.create({
      data: {
        siteId: site.id,
        sessionId: input.session_id,
        source: "web_form",
        browserEventId: input.event_id,
        email: input.email,
        firstName: input.first_name,
        lastName: input.last_name,
        phone: input.phone,
        companyName: company,
        message,
        submission: JSON.parse(JSON.stringify(submission)),
        submittedAt: now,
        submittedTimeZone: site.timeZone,
        submittedAtLocal: inZone(now, site.timeZone).local,
        hubspotTargetPortalId: hubspot?.portalId,
        createdAt: now,
      },
    });
    await tx.consentRecord.create({
      data: {
        leadId: lead.id,
        sessionId: input.session_id,
        ...consent.state,
        source: consent.gpcFromHeaderOnly ? "server_gpc" : "form",
        recordedAt: now,
      },
    });
    const identifiers = identifiersFor({ email: input.email, phone: input.phone });
    await tx.identifier.createMany({
      data: identifiers.map((identifier) => ({ leadId: lead.id, ...identifier })),
      skipDuplicates: true,
    });
    const mayStore =
      input.consent_ad_storage === "granted" || input.consent_analytics_storage === "granted";
    if (input.session_id && mayStore) {
      await fillSessionGaps(tx, {
        sessionId: input.session_id,
        siteId: site.id,
        values: sessionValues(input, undefined, headers.get("user-agent")),
        now,
      });
    }
    const { metaPixelAllowed } = await recordWebsiteLead({ tx, boss, lead, site, now });

    let jobId: string | undefined;
    if (hubspot) {
      jobId = deterministicJobId(`${HUBSPOT_UPSERT_QUEUE}:${lead.id}`);
      await boss.send(
        HUBSPOT_UPSERT_QUEUE,
        { leadId: lead.id, portalId: hubspot.portalId.toString() },
        {
          id: jobId,
          singletonKey: `lead:${lead.id}`,
          startAfter: new Date(Date.now() + UPSERT_JOB_DELAY_SECONDS * 1000),
          db: prismaTxDb(tx),
        },
      );
    }
    return { kind: "recorded", leadId: lead.id, metaPixelAllowed, jobId };
  }, deps.transaction);
}

/** Try the upsert now, for at most 3 seconds. The job is already committed, so any failure just leaves it. */
async function inlineUpsert(
  deps: LeadDeps,
  stored: { leadId: string; jobId?: string },
  log: (event: Record<string, unknown>) => void,
): Promise<HubSpotStep> {
  const { hubspot } = deps;
  if (!hubspot || !stored.jobId) return "not_configured";
  const { clientFor } = hubspot;
  if (!clientFor) return "queued";
  const abort = new AbortController();
  const timeoutMs = deps.inlineTimeoutMs ?? INLINE_UPSERT_MS;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new Error(`no result within ${timeoutMs} ms: outcome unknown`));
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      upsertWebFormLead(
        {
          prisma: deps.prisma,
          clientFor: (portalId) => clientFor(portalId, abort.signal),
          transaction: deps.transaction,
        },
        stored.leadId,
      ),
      deadline,
    ]);
    log({ msg: "inline hubspot upsert", ...result });
  } catch (error) {
    log({
      msg: "inline hubspot upsert failed: left to the queue",
      leadId: stored.leadId,
      error: (error instanceof Error ? error.message : String(error)).replace(
        /[^\s"'<>]+@[^\s"'<>]+/g,
        "[email]",
      ),
    });
    return "queued";
  } finally {
    clearTimeout(timer);
  }
  try {
    await deps.boss.deleteJob(HUBSPOT_UPSERT_QUEUE, stored.jobId);
  } catch {
    // The job will find the lead stamped and do nothing.
  }
  return "upserted";
}

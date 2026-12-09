import { deterministicJobId } from "@repo/core";
import type { Lead, Prisma, Site } from "@repo/db";
import { recordWebsiteLead } from "@repo/delivery";
import { identifiersFor } from "@repo/identity";
import { HUBSPOT_UPSERT_QUEUE, type PgBoss, prismaTxDb } from "@repo/queue";
import { inZone } from "@repo/synthetic";
import type { consentFrom } from "../capture/request.ts";
import { fillSessionGaps, type SessionValues } from "../capture/session.ts";

/**
 * What every form lead writes, whichever way it arrived (`/api/lead` or the Typeform webhook), inside the
 * caller's transaction: the daily cap, then the lead, its consent snapshot, the identifiers, the session
 * gap-fill, the website `lead` conversion with its job, and the `hubspot-upsert` job.
 */

/** One cap for every public form, counted per UTC day. The lock holds until the transaction ends. */
export async function dailyCapReached(
  tx: Prisma.TransactionClient,
  cap: number,
  now: Date,
): Promise<boolean> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('lead-daily-cap', 0))`;
  const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const today = await tx.lead.count({
    where: { source: "web_form", createdAt: { gte: dayStart } },
  });
  return today >= cap;
}

export interface NewLead {
  site: Site;
  browserEventId: string;
  sessionId: string | undefined;
  email: string;
  firstName: string | undefined;
  lastName: string | undefined;
  phone: string | undefined;
  companyName: string | undefined;
  message: string | undefined;
  /** The validated fields: what `lead.submission` keeps. Click IDs only where consent allowed them. */
  submission: Record<string, unknown>;
  submittedAt: Date;
  consent: ReturnType<typeof consentFrom>;
  /** When the consent state was true. */
  consentRecordedAt: Date;
  /** The session's gap-fill. Absent: consent allows storing nothing on a visit. */
  sessionFill: SessionValues | undefined;
  /** The form portal. Absent: nothing goes to HubSpot. */
  portalId: bigint | undefined;
  /** How long the upsert job waits: an inline try runs first, or nothing does. */
  upsertDelaySeconds: number;
  now: Date;
}

export interface WrittenLead {
  lead: Lead;
  metaPixelAllowed: boolean;
  /** The upsert job, when there is a form portal. */
  jobId?: string;
}

export async function writeLead(
  tx: Prisma.TransactionClient,
  boss: PgBoss,
  input: NewLead,
): Promise<WrittenLead> {
  const { site, sessionId, submittedAt, consent, portalId, now } = input;
  const lead = await tx.lead.create({
    data: {
      siteId: site.id,
      sessionId,
      source: "web_form",
      browserEventId: input.browserEventId,
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone,
      companyName: input.companyName,
      message: input.message,
      submission: JSON.parse(JSON.stringify(input.submission)),
      submittedAt,
      submittedTimeZone: site.timeZone,
      submittedAtLocal: inZone(submittedAt, site.timeZone).local,
      hubspotTargetPortalId: portalId,
      createdAt: now,
    },
  });
  await tx.consentRecord.create({
    data: {
      leadId: lead.id,
      sessionId,
      ...consent.state,
      source: consent.gpcFromHeaderOnly ? "server_gpc" : "form",
      recordedAt: input.consentRecordedAt,
    },
  });
  const identifiers = identifiersFor({ email: input.email, phone: input.phone });
  await tx.identifier.createMany({
    data: identifiers.map((identifier) => ({ leadId: lead.id, ...identifier })),
    skipDuplicates: true,
  });
  if (sessionId && input.sessionFill) {
    await fillSessionGaps(tx, { sessionId, siteId: site.id, values: input.sessionFill, now });
  }
  const { metaPixelAllowed } = await recordWebsiteLead({ tx, boss, lead, site, now });

  let jobId: string | undefined;
  if (portalId !== undefined) {
    jobId = deterministicJobId(`${HUBSPOT_UPSERT_QUEUE}:${lead.id}`);
    await boss.send(
      HUBSPOT_UPSERT_QUEUE,
      { leadId: lead.id, portalId: portalId.toString() },
      {
        id: jobId,
        singletonKey: `lead:${lead.id}`,
        startAfter: new Date(Date.now() + input.upsertDelaySeconds * 1000),
        db: prismaTxDb(tx),
      },
    );
  }
  return { lead, metaPixelAllowed, jobId };
}

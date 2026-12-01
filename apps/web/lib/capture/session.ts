import { cleanUrl } from "@repo/capture";
import type { Prisma } from "@repo/db";
import type { CaptureFields } from "./request.ts";

/**
 * The attribution session's columns from one request. Ad identifiers and the user agent are kept only with
 * `ad_storage` granted, whatever the page sent.
 */
export function sessionValues(
  fields: CaptureFields,
  referrer: string | undefined,
  userAgent: string | null,
) {
  const ads = fields.consent_ad_storage === "granted";
  const ad = (value: string | undefined) => (ads ? (value ?? null) : null);
  return {
    landingUrl: (ads ? cleanUrl(fields.landing_url ?? fields.page_url) : undefined) ?? null,
    referrer: cleanUrl(referrer)?.split("?")[0] ?? null,
    gclid: ad(fields.gclid),
    gbraid: ad(fields.gbraid),
    wbraid: ad(fields.wbraid),
    fbclid: ad(fields.fbclid),
    fbc: ad(fields.fbc),
    fbp: ad(fields.fbp),
    msclkid: ad(fields.msclkid),
    ttclid: ad(fields.ttclid),
    utmSource: fields.utm_source ?? null,
    utmMedium: fields.utm_medium ?? null,
    utmCampaign: fields.utm_campaign ?? null,
    utmTerm: fields.utm_term ?? null,
    utmContent: fields.utm_content ?? null,
    userAgent: ad(userAgent?.slice(0, 500) || undefined),
  };
}

export type SessionValues = ReturnType<typeof sessionValues>;

/**
 * Fill the session's empty columns, never overwrite one (PLAN section 6). Returns false when there is no
 * such session for this site, or it was purged.
 */
export async function fillSessionGaps(
  tx: Prisma.TransactionClient,
  input: { sessionId: string; siteId: string; values: SessionValues; now: Date },
): Promise<boolean> {
  const { sessionId, siteId, values, now } = input;
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`session:${sessionId}`}, 0))`;
  const session = await tx.attributionSession.findUnique({ where: { id: sessionId } });
  if (!session || session.siteId !== siteId || session.piiPurgedAt) return false;
  const gaps = Object.fromEntries(
    Object.entries(values).filter(
      ([column, value]) => value !== null && session[column as keyof SessionValues] === null,
    ),
  );
  await tx.attributionSession.update({
    where: { id: sessionId },
    data: { ...gaps, lastSeenAt: new Date(Math.max(now.getTime(), session.lastSeenAt.getTime())) },
  });
  return true;
}

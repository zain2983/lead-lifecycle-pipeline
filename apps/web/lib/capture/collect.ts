import { adIdentifiersAllowed } from "@repo/core";
import type { PrismaClient } from "@repo/db";
import { z } from "zod";
import { captureShape, consentFrom, json, optionalText, readJson } from "./request.ts";
import { fillSessionGaps, sessionValues } from "./session.ts";
import { DEMO_SITE_KEYS, ensureDemoSite } from "./sites.ts";

/**
 * `POST /api/collect` (PLAN Phase 9.1): open a first-party attribution session, or fill the gaps of an
 * existing one, and append the consent state when it changed. Answers `{ session_id }`.
 *
 * Without `ad_storage` or `analytics_storage` granted, nothing new is stored: the only thing recorded is a
 * change of consent on a session that already exists (a withdrawal), which routing reads before sending.
 */
const schema = z.object({
  site_key: z.enum(DEMO_SITE_KEYS as [string, ...string[]]),
  referrer: optionalText(2048),
  ...captureShape,
});

export async function handleCollect(
  request: Request,
  deps: { prisma: PrismaClient; now?: () => Date },
): Promise<Response> {
  const read = await readJson(request);
  if (!read.ok) return json(read.status, { error: read.error });
  const parsed = schema.safeParse(read.body);
  if (!parsed.success) return json(400, { error: "invalid_request" });
  const fields = parsed.data;
  const { prisma } = deps;
  const now = deps.now?.() ?? new Date();
  const allowed =
    fields.consent_ad_storage === "granted" || fields.consent_analytics_storage === "granted";
  if (!allowed && !fields.session_id) return json(200, { session_id: null });

  const site = await ensureDemoSite(prisma, fields.site_key);
  const consent = consentFrom(fields, request.headers);
  const values = sessionValues(
    fields,
    fields.referrer,
    request.headers.get("user-agent"),
    adIdentifiersAllowed(consent.state),
  );

  const sessionId = await prisma.$transaction(async (tx) => {
    let id = fields.session_id;
    if (id) {
      const exists = allowed
        ? await fillSessionGaps(tx, { sessionId: id, siteId: site.id, values, now })
        : (await tx.attributionSession.count({ where: { id, siteId: site.id } })) > 0;
      if (!exists) id = undefined;
    }
    if (!id) {
      if (!allowed) return null;
      // The server makes the handle: an unknown one from the browser is never adopted.
      const made = await tx.attributionSession.create({
        data: { siteId: site.id, firstSeenAt: now, lastSeenAt: now, ...values },
        select: { id: true },
      });
      id = made.id;
    }
    const latest = await tx.consentRecord.findFirst({
      where: { sessionId: id, leadId: null },
      orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    });
    const { state } = consent;
    const changed =
      !latest ||
      (["adStorage", "analyticsStorage", "adUserData", "adPersonalization", "gpc"] as const).some(
        (key) => latest[key] !== state[key],
      );
    if (changed) {
      await tx.consentRecord.create({
        data: {
          sessionId: id,
          ...state,
          source: consent.gpcFromHeaderOnly ? "server_gpc" : "banner",
          recordedAt: now,
        },
      });
    }
    return id;
  });
  return json(200, { session_id: sessionId });
}

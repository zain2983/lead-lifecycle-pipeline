import { errorText, logLine } from "@repo/core";
import { ensureDemoSite } from "../../../../lib/capture/sites.ts";
import { startWebBoss, webDb } from "../../../../lib/db.ts";
import { routeEnv } from "../../../../lib/env.ts";
import { guarded } from "../../../../lib/guarded.ts";
import { forgiveRateLimit, rateLimit } from "../../../../lib/rate-limit.ts";
import { parseForms } from "../../../../lib/typeform/config.ts";
import { ingestTypeformResponse } from "../../../../lib/typeform/ingest.ts";
import { handleTypeformWebhook } from "../../../../lib/typeform/webhook.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function forms(text: string) {
  try {
    return parseForms(text);
  } catch (error) {
    console.error(logLine({ msg: "typeform webhook settings", error: errorText(error) }));
    return null;
  }
}

// Read at request time, not import time, so `next build` works without Typeform settings.
export async function POST(request: Request): Promise<Response> {
  return guarded("typeform webhook", async () => {
    const loaded = routeEnv(["typeformWebhook", "database", "leadForm"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const configured = forms(env.TYPEFORM_FORMS);
    if (!configured) {
      return Response.json(
        { error: "not_configured" },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    const db = webDb(env.DATABASE_URL);
    // One instant for both, so the count is given back to the window it was taken from.
    const at = Date.now();
    return handleTypeformWebhook(request, {
      secret: env.TYPEFORM_WEBHOOK_SECRET,
      forms: configured,
      limit: () => rateLimit(db.prisma, request, "typeform", { now: () => at }),
      forgive: () => forgiveRateLimit(db.prisma, request, "typeform", { now: () => at }),
      // One pg-boss instance per invocation on the shared pool, stopped before the answer goes out.
      ingest: async (form, payload, answers) => {
        const site = await ensureDemoSite(db.prisma, form.site);
        const boss = await startWebBoss(db);
        try {
          return await ingestTypeformResponse(
            {
              prisma: db.prisma,
              boss,
              dailyCap: env.LEAD_DAILY_CAP,
              portalId: env.HUBSPOT_FORM_PORTAL_ID,
              transaction: { timeout: 8_000, maxWait: 4_000 },
            },
            site,
            form,
            payload,
            answers,
          );
        } finally {
          await boss.stop({ timeout: 2_000 });
        }
      },
    });
  });
}

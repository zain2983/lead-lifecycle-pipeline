import type { HubSpotWebhookEvent } from "@repo/crm-hubspot";
import { after } from "next/server";
import { scheduleAfterDrain } from "../../../../lib/after-drain.ts";
import { startWebBoss, webDb } from "../../../../lib/db.ts";
import { routeEnv } from "../../../../lib/env.ts";
import { guarded } from "../../../../lib/guarded.ts";
import { fileCapture } from "../../../../lib/hubspot/capture.ts";
import { ingestHubSpotEvents } from "../../../../lib/hubspot/intake.ts";
import { handleHubSpotWebhook } from "../../../../lib/hubspot/webhook.ts";
import { forgiveRateLimit, rateLimit } from "../../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";
/**
 * HubSpot gives up after 5 s; the intake's transaction times out at 4 s and answers 500 instead. The rest
 * is for the `after()` drain (20 s plus start and stop), which runs once the response is out.
 */
export const maxDuration = 60;

/** One pg-boss instance per invocation on the shared pool, stopped before the answer goes out. */
async function ingest(databaseUrl: string, events: HubSpotWebhookEvent[]) {
  const db = webDb(databaseUrl);
  const boss = await startWebBoss(db);
  try {
    return { ...(await ingestHubSpotEvents(db.prisma, boss, events)) };
  } finally {
    await boss.stop({ timeout: 2_000 });
  }
}

// Read at request time, not import time, so `next build` works without HubSpot credentials.
export async function POST(request: Request): Promise<Response> {
  return guarded("hubspot webhook", async () => {
    const loaded = routeEnv(["hubspotWebhook", "database"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const { prisma } = webDb(env.DATABASE_URL);
    // One instant for both, so the count is given back to the window it was taken from.
    const at = Date.now();
    const response = await handleHubSpotWebhook(request, {
      limit: () => rateLimit(prisma, request, "hubspot", { now: () => at }),
      forgive: () => forgiveRateLimit(prisma, request, "hubspot", { now: () => at }),
      clientSecret: env.HUBSPOT_CLIENT_SECRET,
      publicWebhookUrl: env.PUBLIC_WEBHOOK_URL,
      ingest: (events) => ingest(env.DATABASE_URL, events),
      // Local live tests only; ignored on Vercel even if set by mistake.
      capture:
        env.HUBSPOT_WEBHOOK_CAPTURE_DIR && !process.env.VERCEL
          ? fileCapture(env.HUBSPOT_WEBHOOK_CAPTURE_DIR)
          : undefined,
    });
    // Schedules nothing until a DB-only queue exists (lib/after-drain.ts).
    if (response.ok) scheduleAfterDrain(after, env.DATABASE_URL);
    return response;
  });
}

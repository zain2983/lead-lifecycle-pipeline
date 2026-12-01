import { errorText, logLine } from "@repo/core";
import { type GoHighLevelWebhook, gohighlevelConfig, parsePublicKey } from "@repo/crm-gohighlevel";
import { ingestGoHighLevelEvent } from "@repo/delivery";
import { startWebBoss, webDb } from "../../../../lib/db.ts";
import { routeEnv } from "../../../../lib/env.ts";
import { handleGoHighLevelWebhook } from "../../../../lib/gohighlevel/webhook.ts";
import { guarded } from "../../../../lib/guarded.ts";
import { forgiveRateLimit, rateLimit } from "../../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** One pg-boss instance per invocation on the shared pool, stopped before the answer goes out. */
async function ingest(databaseUrl: string, event: GoHighLevelWebhook) {
  const db = webDb(databaseUrl);
  const boss = await startWebBoss(db);
  try {
    return await ingestGoHighLevelEvent(
      { prisma: db.prisma, boss, transaction: { timeout: 8_000, maxWait: 4_000 } },
      event,
    );
  } finally {
    await boss.stop({ timeout: 2_000 });
  }
}

function settings(env: { GHL_WEBHOOK_PUBLIC_KEY: string; GHL_LOCATION_IDS: string }) {
  try {
    return {
      publicKey: parsePublicKey(env.GHL_WEBHOOK_PUBLIC_KEY),
      locationIds: gohighlevelConfig({ locationIds: env.GHL_LOCATION_IDS }).locationIds,
    };
  } catch (error) {
    console.error(logLine({ msg: "gohighlevel webhook settings", error: errorText(error) }));
    return null;
  }
}

// Read at request time, not import time, so `next build` works without GoHighLevel settings.
export async function POST(request: Request): Promise<Response> {
  return guarded("gohighlevel webhook", async () => {
    const loaded = routeEnv(["gohighlevelWebhook", "database"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const configured = settings(env);
    if (!configured) {
      return Response.json(
        { error: "not_configured" },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    const { prisma } = webDb(env.DATABASE_URL);
    // One instant for both, so the count is given back to the window it was taken from.
    const at = Date.now();
    return handleGoHighLevelWebhook(request, {
      ...configured,
      appId: env.GHL_APP_ID ?? null,
      limit: () => rateLimit(prisma, request, "gohighlevel", { now: () => at }),
      forgive: () => forgiveRateLimit(prisma, request, "gohighlevel", { now: () => at }),
      ingest: (event) => ingest(env.DATABASE_URL, event),
    });
  });
}

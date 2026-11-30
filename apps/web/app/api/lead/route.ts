import { logLine } from "@repo/core";
import { json } from "../../../lib/capture/request.ts";
import { startWebBoss, webDb } from "../../../lib/db.ts";
import { routeEnv } from "../../../lib/env.ts";
import { guarded } from "../../../lib/guarded.ts";
import { hubspotFormFromEnv, verifierFromEnv } from "../../../lib/lead/deps.ts";
import { handleLead } from "../../../lib/lead/submit.ts";
import { rateLimit } from "../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const log = (event: Record<string, unknown>) => console.info(logLine(event));

export async function POST(request: Request): Promise<Response> {
  return guarded("lead", async () => {
    const loaded = routeEnv(["database", "leadForm"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const db = webDb(env.DATABASE_URL);
    const limited = await rateLimit(db.prisma, request, "lead");
    if (limited) return limited;
    const verifyTurnstile = verifierFromEnv(env);
    if (!verifyTurnstile) return json(503, { status: "rejected", error: "form_not_configured" });
    const boss = await startWebBoss(db);
    try {
      return await handleLead(request, {
        prisma: db.prisma,
        boss,
        verifyTurnstile,
        dailyCap: env.LEAD_DAILY_CAP,
        hubspot: hubspotFormFromEnv(env, db.prisma, log),
        log,
      });
    } finally {
      await boss.stop({ timeout: 2_000 });
    }
  });
}

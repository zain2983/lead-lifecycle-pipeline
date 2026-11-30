import { loadEnv } from "@repo/core";
import { json } from "../../../lib/capture/request.ts";
import { startWebBoss, webDb } from "../../../lib/db.ts";
import { hubspotFormFromEnv, verifierFromEnv } from "../../../lib/lead/deps.ts";
import { handleLead } from "../../../lib/lead/submit.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const log = (event: Record<string, unknown>) => console.info(JSON.stringify(event));

export async function POST(request: Request): Promise<Response> {
  const env = loadEnv(["database", "leadForm"]);
  const verifyTurnstile = verifierFromEnv(env);
  if (!verifyTurnstile) return json(503, { status: "rejected", error: "form_not_configured" });
  const db = webDb(env.DATABASE_URL);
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
}

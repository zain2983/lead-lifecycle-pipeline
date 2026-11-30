import { decideBatch } from "@repo/corrections/review";
import { handleCorrectionDecision } from "../../../../../lib/console/correction-decision.ts";
import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const loaded = routeEnv(["consoleAdmin", "database"]);
  if (!loaded.ok) return loaded.response;
  const { env } = loaded;
  const { id } = await params;
  return handleCorrectionDecision(request, id, {
    passcode: env.ADMIN_PASSCODE,
    decide: (batchId, decision) => decideBatch(webDb(env.DATABASE_URL).prisma, batchId, decision),
  });
}

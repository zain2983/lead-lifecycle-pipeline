import { loadEnv } from "@repo/core";
import { decideBatch } from "@repo/corrections/review";
import { handleCorrectionDecision } from "../../../../../lib/console/correction-decision.ts";
import { webDb } from "../../../../../lib/db.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const env = loadEnv(["consoleAdmin", "database"]);
  const { id } = await params;
  return handleCorrectionDecision(request, id, {
    passcode: env.ADMIN_PASSCODE,
    decide: (batchId, decision) => decideBatch(webDb(env.DATABASE_URL).prisma, batchId, decision),
  });
}

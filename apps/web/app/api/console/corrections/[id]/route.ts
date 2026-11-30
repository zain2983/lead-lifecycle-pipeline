import { decideBatch } from "@repo/corrections/review";
import { handleCorrectionDecision } from "../../../../../lib/console/correction-decision.ts";
import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";
import { guarded } from "../../../../../lib/guarded.ts";
import { rateLimit } from "../../../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded("console corrections", async () => {
    const loaded = routeEnv(["consoleAdmin", "database"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const { prisma } = webDb(env.DATABASE_URL);
    const limited = await rateLimit(prisma, request, "console");
    if (limited) return limited;
    const { id } = await params;
    return handleCorrectionDecision(request, id, {
      passcode: env.ADMIN_PASSCODE,
      decide: (batchId, decision) => decideBatch(prisma, batchId, decision),
    });
  });
}

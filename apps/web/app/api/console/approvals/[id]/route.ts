import { decideApproval } from "@repo/agent-runtime/store";
import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";
import { guarded } from "../../../../../lib/guarded.ts";
import { rateLimit } from "../../../../../lib/rate-limit.ts";
import { handleDecision } from "../../../../../lib/sim/decision.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded("console approvals", async () => {
    const loaded = routeEnv(["consoleAdmin", "database"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    const { prisma } = webDb(env.DATABASE_URL);
    const limited = await rateLimit(prisma, request, "console");
    if (limited) return limited;
    const { id } = await params;
    return handleDecision(request, id, {
      passcode: env.ADMIN_PASSCODE,
      decide: (approvalId, decision) => decideApproval(prisma, approvalId, decision),
    });
  });
}

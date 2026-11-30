import { decideApproval } from "@repo/agent-runtime/store";
import { webDb } from "../../../../../lib/db.ts";
import { routeEnv } from "../../../../../lib/env.ts";
import { handleDecision } from "../../../../../lib/sim/decision.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const loaded = routeEnv(["consoleAdmin", "database"]);
  if (!loaded.ok) return loaded.response;
  const { env } = loaded;
  const { id } = await params;
  return handleDecision(request, id, {
    passcode: env.ADMIN_PASSCODE,
    decide: (approvalId, decision) =>
      decideApproval(webDb(env.DATABASE_URL).prisma, approvalId, decision),
  });
}

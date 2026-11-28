import { decideApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { webDb } from "../../../../../lib/db.ts";
import { handleDecision } from "../../../../../lib/sim/decision.ts";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const env = loadEnv(["consoleAdmin", "database"]);
  const { id } = await params;
  return handleDecision(request, id, {
    passcode: env.ADMIN_PASSCODE,
    decide: (approvalId, decision) =>
      decideApproval(webDb(env.DATABASE_URL).prisma, approvalId, decision),
  });
}

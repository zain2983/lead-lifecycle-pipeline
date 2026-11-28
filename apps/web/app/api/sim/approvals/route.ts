import { recordPendingApproval } from "@repo/agent-runtime/store";
import { loadEnv } from "@repo/core";
import { webDb } from "../../../../lib/db.ts";
import { handleApprovalNotification } from "../../../../lib/sim/notification.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const env = loadEnv(["simApprovals", "database"]);
  return handleApprovalNotification(request, {
    secret: env.SIM_APPROVAL_SECRET,
    record: (proposal) => recordPendingApproval(webDb(env.DATABASE_URL).prisma, proposal),
  });
}

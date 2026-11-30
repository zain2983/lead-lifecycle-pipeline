import { recordPendingApproval } from "@repo/agent-runtime/store";
import { webDb } from "../../../../lib/db.ts";
import { routeEnv } from "../../../../lib/env.ts";
import { guarded } from "../../../../lib/guarded.ts";
import { handleApprovalNotification } from "../../../../lib/sim/notification.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return guarded("sim approvals", async () => {
    const loaded = routeEnv(["simApprovals", "database"]);
    if (!loaded.ok) return loaded.response;
    const { env } = loaded;
    return handleApprovalNotification(request, {
      secret: env.SIM_APPROVAL_SECRET,
      record: (proposal) => recordPendingApproval(webDb(env.DATABASE_URL).prisma, proposal),
    });
  });
}

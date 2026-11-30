import { handleCollect } from "../../../lib/capture/collect.ts";
import { webDb } from "../../../lib/db.ts";
import { routeEnv } from "../../../lib/env.ts";
import { guarded } from "../../../lib/guarded.ts";
import { rateLimit } from "../../../lib/rate-limit.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return guarded("collect", async () => {
    const loaded = routeEnv(["database"]);
    if (!loaded.ok) return loaded.response;
    const { prisma } = webDb(loaded.env.DATABASE_URL);
    return (
      (await rateLimit(prisma, request, "collect")) ?? (await handleCollect(request, { prisma }))
    );
  });
}

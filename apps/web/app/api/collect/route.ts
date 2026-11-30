import { loadEnv } from "@repo/core";
import { handleCollect } from "../../../lib/capture/collect.ts";
import { webDb } from "../../../lib/db.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const env = loadEnv(["database"]);
  return handleCollect(request, { prisma: webDb(env.DATABASE_URL).prisma });
}

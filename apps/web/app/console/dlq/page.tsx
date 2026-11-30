import { loadEnv } from "@repo/core";
import { poolDb } from "@repo/queue";
import type { Metadata } from "next";
import { deadLetterPage } from "../../../lib/console/deliveries.ts";
import { requireAdmin } from "../../../lib/console/require-admin.ts";
import { DeadLetterView } from "../../../lib/console/views.tsx";
import { webDb } from "../../../lib/db.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dead letters", robots: { index: false } };

export default async function DeadLetterRoute() {
  await requireAdmin();
  const { prisma, bossPool } = webDb(loadEnv(["database"]).DATABASE_URL);
  return <DeadLetterView {...(await deadLetterPage(prisma, poolDb(bossPool)))} />;
}

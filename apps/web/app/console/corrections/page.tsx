import { loadEnv } from "@repo/core";
import { listBatches } from "@repo/corrections/review";
import type { Metadata } from "next";
import { CorrectionsView } from "../../../lib/console/corrections-view.tsx";
import { requireAdmin } from "../../../lib/console/require-admin.ts";
import { webDb } from "../../../lib/db.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Corrections", robots: { index: false } };

export default async function CorrectionsRoute({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  await requireAdmin();
  const { result } = await searchParams;
  const { prisma } = webDb(loadEnv(["database"]).DATABASE_URL);
  return <CorrectionsView batches={await listBatches(prisma)} result={result} />;
}

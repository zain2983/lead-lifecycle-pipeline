import { loadEnv } from "@repo/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { deliveryDetail } from "../../../../lib/console/deliveries.ts";
import { requireAdmin } from "../../../../lib/console/require-admin.ts";
import { DeliveryDetailView } from "../../../../lib/console/views.tsx";
import { webDb } from "../../../../lib/db.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Delivery", robots: { index: false } };

export default async function DeliveryRoute({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const event = await deliveryDetail(webDb(loadEnv(["database"]).DATABASE_URL).prisma, id);
  if (!event) notFound();
  return <DeliveryDetailView event={event} />;
}

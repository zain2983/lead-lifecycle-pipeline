import { errorText, loadEnv, logLine } from "@repo/core";
import type { Metadata } from "next";
import { webDb } from "../../lib/db.ts";
import { cached } from "../../lib/status/cache.ts";
import { loadStatus } from "../../lib/status/load.ts";
import { StatusView } from "../../lib/status/view.tsx";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Pipeline status",
  description:
    "Counts by stage and outcome, the last reconciliation and queue depth. Synthetic data.",
  robots: { index: false },
};

const failed = (msg: string) => (error: unknown) =>
  console.error(logLine({ msg, error: errorText(error, 300) }));

const status = cached(30_000, () =>
  loadStatus(webDb(loadEnv(["database"]).DATABASE_URL).prisma, {
    onQueueError: failed("status: queue depth unreadable"),
  }),
);

/** Public, no passcode: counts only (lib/status/load.ts). The console pages stay behind it. */
export default async function StatusPage() {
  const read = await status().catch((error: unknown) => {
    failed("status unreadable")(error);
    return null;
  });
  return <StatusView status={read} />;
}

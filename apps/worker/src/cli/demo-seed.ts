// pnpm demo:seed [--days 14] [--seed 42]
//
// Fills a LOCAL database with simulated traffic on two made-up sites, then stores one reconciliation of it, so
// the status page and the CLIs have something to read. The traffic runs through the real pipeline code
// against in-process fakes of HubSpot, Meta and Google (../scenario/world.ts): nothing leaves the machine,
// and nothing a fake answers is a platform response. Refuses a database that isn't on localhost.
import { parseArgs } from "node:util";
import { errorText, loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { assertLocalDatabase } from "@repo/queue";
import { reconcile } from "@repo/reconciliation";
import { startWorld } from "../scenario/world.ts";

const DAY = 86_400_000;
const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    days: { type: "string", default: "14" },
    seed: { type: "string", default: "42" },
  },
});
const days = Number(values.days);
const seed = Number(values.seed);
if (!Number.isInteger(days) || days < 1 || days > 60 || !Number.isSafeInteger(seed)) {
  console.error("usage: pnpm demo:seed [--days 1..60] [--seed <n>]");
  process.exit(64);
}

loadRootEnvFile();
const env = loadEnv(["database", "databaseDirect"]);
try {
  assertLocalDatabase(env.DATABASE_URL);
  assertLocalDatabase(env.DIRECT_URL);
} catch {
  console.error(
    "demo:seed writes simulated rows, so it runs only against a database on localhost.",
  );
  process.exit(1);
}

const prisma = createPrismaClient(env.DATABASE_URL);
// The last simulated day is yesterday: nothing is dated in the future.
const midnight = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const firstDay = new Date(midnight.getTime() - days * DAY);
try {
  const world = await startWorld({ prisma, connectionString: env.DIRECT_URL, seed, firstDay });
  try {
    for (let day = 0; day < days; day++) {
      // One contact write and one website conversion fail every retry, near the end.
      if (day === days - 5) world.breakNext("upsert");
      if (day === days - 3) world.breakNext("delivery");
      await world.runDay({ platformTrouble: true });
    }
    const date = (at: Date) => at.toISOString().slice(0, 10);
    const report = await reconcile(prisma, {
      from: date(firstDay),
      to: date(new Date(midnight.getTime() - DAY)),
      now: world.clock.now,
      scope: world.scope,
      pgBossSchema: world.schema,
      showedStageIds: world.showedStageIds,
    });
    console.log(
      `Seeded ${days} simulated days (${report.from} to ${report.to}), tag ${world.tag}.\n` +
        `Stored reconciliation ${report.runId}: unexplained gap ${report.unexplainedGap}.\n` +
        "Platform answers came from in-process fakes. The simulator's queue is removed now, so a later\n" +
        "reconciliation of the whole database reports its waiting records as unexplained.",
    );
    if (report.unexplainedGap !== 0) process.exitCode = 1;
  } finally {
    await world.close();
  }
} catch (error) {
  console.error(errorText(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

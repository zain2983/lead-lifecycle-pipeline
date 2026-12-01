// What the retention rules leave of a load run, on the load run's own database: apply them with the clock
// moved forward, then compare sizes. **Deletes rows**; local databases only.
// `node --import tsx src/load/after-retention.ts <days ahead>...`
import { loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { assertLocalDatabase } from "@repo/queue";
import { retention } from "../ops/retention.ts";
import { sizes } from "./measure.ts";
import { megabytes } from "./report.ts";

loadRootEnvFile();
const { DATABASE_URL } = loadEnv(["database"]);
assertLocalDatabase(DATABASE_URL);
const prisma = createPrismaClient(DATABASE_URL);
const [counted] = await prisma.$queryRaw<
  { leads: number }[]
>`SELECT count(*)::int AS leads FROM lead`;
const leads = counted?.leads ?? 0;

/** Compacted sizes: what the rows need, without the space updates and deletes left behind. */
async function measure(label: string) {
  await prisma.$executeRawUnsafe("VACUUM (FULL, ANALYZE)");
  const found = await sizes(prisma);
  console.log(`\n## ${label}\n`);
  console.log(`Database ${megabytes(found.databaseBytes)} MB.\n`);
  console.log("| Table | Rows | MB | MB per 10,000 leads |\n| --- | --- | --- | --- |");
  for (const t of found.tables.filter((t) => t.rows > 20)) {
    console.log(
      `| ${t.table} | ${t.rows} | ${megabytes(t.totalBytes)} | ${megabytes((t.totalBytes / leads) * 10_000)} |`,
    );
  }
  return found.databaseBytes;
}

console.log(`# Retention applied to a load run (${leads} leads)`);
await measure("As the run left it");
for (const days of process.argv.slice(2).map(Number)) {
  const began = Date.now();
  const result = await retention(prisma, {
    apply: true,
    now: new Date(Date.now() + days * 86_400_000),
  });
  console.log(
    `\nRetention as of ${days} days later took ${((Date.now() - began) / 1000).toFixed(1)} s:`,
  );
  console.log(`\`${logLine({ retention: result })}\``);
  await measure(`${days} days later`);
}
await prisma.$disconnect();

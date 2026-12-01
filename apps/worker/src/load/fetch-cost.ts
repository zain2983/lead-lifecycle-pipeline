// How long one pg-boss fetch takes on a `key_strict_fifo` queue as its backlog grows, in a throwaway
// schema on the local database. `node --import tsx src/load/fetch-cost.ts`
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPgPool } from "@repo/db";
import { assertLocalDatabase, CONVERSION_GOOGLE_QUEUE, ensureQueues } from "@repo/queue";
import { createIsolatedSchema } from "@repo/queue/testing";

const SAMPLES = 40;
loadRootEnvFile();
const { DIRECT_URL } = loadEnv(["databaseDirect"]);
assertLocalDatabase(DIRECT_URL);
const queues = await createIsolatedSchema(DIRECT_URL);
const pool = createPgPool(DIRECT_URL, { max: 1 });
try {
  const boss = queues.boss();
  await boss.start();
  await ensureQueues(boss);
  console.log("| Jobs waiting | Fetches timed | Median ms | p95 ms |\n| --- | --- | --- | --- |");
  let waiting = 0;
  for (const backlog of [100, 1_000, 5_000, 10_000, 30_000, 60_000]) {
    for (; waiting < backlog; waiting += 100) {
      await boss.insert(
        CONVERSION_GOOGLE_QUEUE,
        Array.from({ length: 100 }, (_, i) => ({ data: {}, singletonKey: `k${waiting + i}` })),
      );
    }
    await pool.query(`ANALYZE ${queues.schema}.job_common`);
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const began = performance.now();
      const [job] = await boss.fetch(CONVERSION_GOOGLE_QUEUE);
      times.push(performance.now() - began);
      if (!job) throw new Error("nothing fetched");
      // Done and gone, then one new job: the backlog stays the size being measured.
      await boss.deleteJob(CONVERSION_GOOGLE_QUEUE, job.id);
      await boss.send(CONVERSION_GOOGLE_QUEUE, {}, { singletonKey: `again-${backlog}-${i}` });
    }
    times.sort((a, b) => a - b);
    const at = (share: number) => (times[Math.floor(share * (times.length - 1))] ?? 0).toFixed(1);
    console.log(`| ${backlog} | ${SAMPLES} | ${at(0.5)} | ${at(0.95)} |`);
  }
} finally {
  await pool.end();
  await queues.drop();
}

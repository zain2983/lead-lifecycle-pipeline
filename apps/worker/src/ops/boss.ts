import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createBoss, type PgBoss, startBossWithRetry } from "@repo/queue";

/**
 * Run one operator command on a short-lived pg-boss instance on the session pooler (`DIRECT_URL`): two
 * connections, no maintenance. Returns false, after printing the error, when it failed.
 */
export async function withOpsBoss(work: (boss: PgBoss) => Promise<void>): Promise<boolean> {
  loadRootEnvFile();
  let boss: PgBoss | undefined;
  try {
    const { DIRECT_URL } = loadEnv(["databaseDirect"]);
    boss = await startBossWithRetry(() =>
      createBoss({ mode: "vercel", connectionString: DIRECT_URL }),
    );
    await work(boss);
    return true;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await boss?.stop();
  }
}

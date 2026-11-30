import { loadEnv } from "@repo/core";
import { createPgPool, createPrismaClient, type PrismaClient } from "@repo/db";
import type { PgBoss } from "@repo/queue";
import { withOpsBoss } from "./boss.ts";

/** An operator command that needs the app's tables as well as the queues. */
export async function withOpsDb(
  work: (boss: PgBoss, prisma: PrismaClient) => Promise<void>,
): Promise<boolean> {
  return withOpsBoss(async (boss) => {
    const { DATABASE_URL } = loadEnv(["database"]);
    const pool = createPgPool(DATABASE_URL, { max: 2, applicationName: "ops:prisma" });
    const prisma = createPrismaClient(pool);
    try {
      await work(boss, prisma);
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });
}

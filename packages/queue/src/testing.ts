// Test support only (`@repo/queue/testing`): a throwaway pg-boss schema, so a test can use the app's real
// queue names and let workers consume them without touching jobs another suite or a developer has queued.
import { randomUUID } from "node:crypto";
import { createPgPool } from "@repo/db";
import type { ConstructorOptions, PgBoss } from "pg-boss";
import { type BossMode, createBoss } from "./boss.ts";
import { APP_QUEUES, type AppQueueDefinition } from "./queues.ts";

export interface IsolatedSchema {
  schema: string;
  /** A fresh, unstarted instance on this schema. */
  boss(mode?: BossMode, overrides?: Partial<ConstructorOptions>): PgBoss;
  /** Stop every instance `boss()` made, then drop the schema. */
  drop(): Promise<void>;
}

export async function createIsolatedSchema(connectionString: string): Promise<IsolatedSchema> {
  const schema = `pgboss_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const instances: PgBoss[] = [];
  const make: IsolatedSchema["boss"] = (mode = "vercel", overrides = {}) => {
    const boss = createBoss({ mode, connectionString, overrides: { schema, ...overrides } });
    instances.push(boss);
    return boss;
  };
  // Only here does a test migrate: it installs pg-boss into its own schema.
  const installer = make("vercel", { migrate: true });
  await installer.start();
  await installer.stop();
  return {
    schema,
    boss: make,
    async drop() {
      for (const boss of instances) await boss.stop({ timeout: 2_000 });
      const pool = createPgPool(connectionString, { max: 1 });
      try {
        await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await pool.end();
      }
    },
  };
}

/** The app's queues with their real options, except that retries are immediate. */
export function immediateRetries(
  queues: readonly AppQueueDefinition[] = APP_QUEUES,
): AppQueueDefinition[] {
  return queues.map((queue) => {
    const { retryDelayMax: _, ...options } = queue.options;
    return { ...queue, options: { ...options, retryDelay: 0, retryBackoff: false } };
  });
}

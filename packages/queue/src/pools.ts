/**
 * How many connections each long-running or CLI process may open on the **session pooler** (`DIRECT_URL`,
 * :5432). Supabase Free gives that pooler 15, shared by every client, so the processes that can run at
 * once must stay under it together. Prisma clients use the transaction pooler (`DATABASE_URL`, :6543).
 * docs/adr/0002-queue-and-db.md.
 */
export const SESSION_POOLER_LIMIT = 15;

export const SESSION_POOL_MAX = {
  /** The local worker's pg-boss pool. */
  worker: 5,
  /** pg-boss's dedicated LISTEN connection in the worker, outside its pool. */
  workerListen: 1,
  /** `pnpm ops sweep --once` on GitHub Actions. */
  sweeper: 3,
  /** `pnpm ops queues` and `pnpm ops replay`. */
  opsCli: 2,
} as const;

# @repo/queue

pg-boss in the app's Postgres: queue definitions, routing, run modes, dead-letters and replay. The decisions are in
[`docs/adr/0002-queue-and-db.md`](../../docs/adr/0002-queue-and-db.md).

| Command                                               | What it does                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pnpm --filter @repo/queue migrate`                   | Create or upgrade the `pgboss` schema (generates the Prisma client first: the CLI imports it) |
| `pnpm --filter @repo/queue reset-local [--dry-run]`   | Local databases only: delete queues whose policy changed, **with their jobs**, and recreate   |
| `pnpm --filter @repo/worker start`                    | The local worker: the only consumer of `triage`                                               |
| `pnpm ops queues [--json]`                            | Depth by state, oldest waiting job, dead-letter size, blocked contacts                        |
| `pnpm ops replay --queue <name> --since 6h --dry-run` | Put dead-lettered and failed jobs back (drop `--dry-run` to do it)                            |
| `pnpm ops sweep --once`                               | One sweeper pass, as `sweeper.yml` runs it                                                    |

A blocked contact on `conversion-*` or `hubspot-upsert`: fix the cause (`ops queues` names the failed job), run
`ops replay` with `--dry-run`, then without. Don't delete the failed job unless its payload should be lost.

Tests use `createIsolatedSchema()` from `@repo/queue/testing` when they consume an app queue, so they never take
another suite's jobs.

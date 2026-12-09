import { readFileSync } from "node:fs";
import { loadEnv } from "@repo/core";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Migration 20261209000000_sweep_dispatch (docs/adr/0024-sweep-dispatch.md). Local and CI Postgres have no
// pg_cron, pg_net or Vault, so the function is created here against stand-ins for `vault` and `net`, inside a
// transaction that is rolled back. Nothing is sent anywhere.

const migration = readFileSync(
  new URL("../prisma/migrations/20261209000000_sweep_dispatch/migration.sql", import.meta.url),
  "utf8",
);
const functionSql = migration.split("-- BEGIN function")[1]?.split("-- END function")[0] ?? "";

const STUBS = `
  CREATE SCHEMA vault;
  CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
  CREATE SCHEMA net;
  CREATE TABLE net.sent (url text, body jsonb, headers jsonb, timeout_ms int);
  CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', params jsonb DEFAULT '{}',
    headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 2000) RETURNS bigint LANGUAGE sql AS
    'INSERT INTO net.sent VALUES (url, body, headers, timeout_milliseconds); SELECT 1::bigint';
  CREATE SCHEMA ops_private;
`;

let pool: pg.Pool;
let db: pg.PoolClient;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: loadEnv(["database"]).DATABASE_URL, max: 1 });
  db = await pool.connect();
});
afterAll(async () => {
  db.release();
  await pool.end();
});

const dispatch = async () =>
  (await db.query<{ id: string | null }>("SELECT ops_private.dispatch_sweeper() AS id")).rows[0]
    ?.id;
const sent = async () => (await db.query("SELECT * FROM net.sent")).rows;

describe("sweep dispatch migration", () => {
  it("succeeds and creates nothing where pg_cron and pg_net are not available", async () => {
    const available = await db.query(
      "SELECT 1 FROM pg_available_extensions WHERE name IN ('pg_cron', 'pg_net')",
    );
    expect(available.rowCount).toBe(0);
    await db.query(migration);
    const schema = await db.query("SELECT 1 FROM pg_namespace WHERE nspname = 'ops_private'");
    expect(schema.rowCount).toBe(0);
  });

  describe("the function", () => {
    beforeEach(async () => {
      await db.query("BEGIN");
      await db.query(STUBS);
      await db.query(functionSql);
      return async () => {
        await db.query("ROLLBACK");
      };
    });

    it("does nothing while the Vault secret is absent or blank", async () => {
      expect(await dispatch()).toBeNull();
      await db.query(
        "INSERT INTO vault.decrypted_secrets VALUES ('github_sweep_dispatch_token', E' \\n')",
      );
      expect(await dispatch()).toBeNull();
      expect(await sent()).toEqual([]);
    });

    it("asks GitHub to run sweeper.yml on main, with the trimmed token", async () => {
      await db.query(
        `INSERT INTO vault.decrypted_secrets VALUES ('other', 'no'),
           ('github_sweep_dispatch_token', E'fake-token\\n')`,
      );
      expect(await dispatch()).toBe("1");
      expect(await sent()).toEqual([
        {
          url: "https://api.github.com/repos/zain2983/lead-lifecycle-pipeline/actions/workflows/sweeper.yml/dispatches",
          body: { ref: "main" },
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: "Bearer fake-token",
            "Content-Type": "application/json",
            "User-Agent": "lead-lifecycle-pipeline-sweep-dispatch",
            "X-GitHub-Api-Version": "2026-03-10",
          },
          timeout_ms: 10_000,
        },
      ]);
    });

    it("cannot be executed by PUBLIC", async () => {
      const { rows } = await db.query(
        `SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         WHERE p.oid = 'ops_private.dispatch_sweeper()'::regprocedure AND a.grantee = 0`,
      );
      expect(rows).toEqual([]);
    });
  });
});

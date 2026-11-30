import { loadEnv } from "@repo/core";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

// The hand-written rules of 20261130090000_delivery_checks, in a transaction that is rolled back.
const pool = new pg.Pool({ connectionString: loadEnv(["database"]).DATABASE_URL, max: 1 });
afterAll(() => pool.end());

describe("delivery_check", () => {
  it("is append-only, and never says something was withheld by policy", async () => {
    const client = await pool.connect();
    const violation = async (sql: string) => {
      await client.query("SAVEPOINT attempt");
      try {
        await client.query(sql);
        return null;
      } catch (error) {
        return (error as { constraint?: string }).constraint ?? (error as Error).message;
      } finally {
        await client.query("ROLLBACK TO SAVEPOINT attempt");
      }
    };
    try {
      await client.query("BEGIN");
      await client.query(`
        WITH l AS (
          INSERT INTO lead (source, email, submitted_at, submitted_time_zone, submitted_at_local)
          VALUES ('hubspot_direct', 'delivery.check@example.com', now(), 'UTC',
            '2026-11-30T10:00:00+00:00') RETURNING id
        ), e AS (
          INSERT INTO conversion_event (lead_id, event_id, action, tier, recorded_by, event_time,
            routing_decision, rule_version)
          SELECT id, repeat('c', 64), 'mql', 'secondary', 'simulated_triage', now(), '{}', 'test'
          FROM l RETURNING id
        )
        INSERT INTO delivery_check (conversion_event_id, destination, platform_request_id,
          check_number, state, checked_at)
        SELECT id, 'google', 'FAKE-1', 1, 'pending', now() FROM e`);
      expect(await violation("UPDATE delivery_check SET state = 'accepted'")).toBe(
        "delivery_check_append_only",
      );
      expect(await violation("DELETE FROM delivery_check")).toBe("delivery_check_append_only");
      expect(
        await violation(
          `INSERT INTO delivery_check (conversion_event_id, destination, platform_request_id,
             check_number, state, checked_at)
           SELECT conversion_event_id, destination, 'FAKE-2', 1, 'not_sent_policy', now()
           FROM delivery_check`,
        ),
      ).toBe("delivery_check_was_sent");
      // A simulated triage label can't be a primary signal.
      expect(await violation("UPDATE conversion_event SET tier = 'primary'")).toBe(
        "conversion_event_primary_is_a_sales_outcome",
      );
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

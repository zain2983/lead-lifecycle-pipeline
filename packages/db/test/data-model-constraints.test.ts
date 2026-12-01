import { CONVERSION_ACTIONS, conversionEventId, loadEnv } from "@repo/core";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The Phase 8 migration's hand-written rules (CHECK constraints and triggers). Each test runs in a
// transaction that is rolled back, so nothing is left behind, append-only rows included.

let pool: pg.Pool;
let client: pg.PoolClient;

beforeAll(() => {
  pool = new pg.Pool({ connectionString: loadEnv(["database"]).DATABASE_URL, max: 1 });
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  client = await pool.connect();
  await client.query("BEGIN");
  return async () => {
    await client.query("ROLLBACK");
    client.release();
  };
});

/** Run `sql` inside a savepoint and return the violated constraint's name (or null if it succeeded). */
async function violation(sql: string, params: unknown[] = []): Promise<string | null> {
  await client.query("SAVEPOINT attempt");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT attempt");
    return null;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");
    return (error as { constraint?: string }).constraint ?? (error as Error).message;
  }
}

async function id(sql: string, params: unknown[] = []): Promise<string> {
  const { rows } = await client.query<{ id: string }>(sql, params);
  const value = rows[0]?.id;
  if (!value) throw new Error("no id returned");
  return value;
}

const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const UUID = "0f0e0d0c-0b0a-4908-8706-050403020100";

const session = () =>
  id(
    `INSERT INTO attribution_session (site_id, first_seen_at, last_seen_at, landing_url, gclid, fbp,
       user_agent, utm_source)
     VALUES ((SELECT id FROM site WHERE key = 'rules-test'), now(), now(),
       'https://rules-test.example.com/?gclid=synthetic-gclid-1', 'synthetic-gclid-1', 'fb.1.1.2',
       'synthetic-agent', 'google') RETURNING id`,
  );

async function lead(sessionId: string | null = null): Promise<string> {
  return id(
    `INSERT INTO lead (source, email, session_id, submitted_at, submitted_time_zone, submitted_at_local)
     VALUES ('hubspot_direct', 'constraints@example.com', $1, now(), 'UTC',
       '2026-11-03T14:05:00+00:00') RETURNING id`,
    [sessionId],
  );
}

beforeEach(async () => {
  await client.query(
    `INSERT INTO site (key, name, domain, vertical, time_zone)
     VALUES ('rules-test', 'Test', 'rules-test.example.com', 'b2b_saas', 'UTC')`,
  );
});

const insertEvent = `INSERT INTO conversion_event (lead_id, event_id, action, occurrence_key, tier,
    recorded_by, event_time, value, currency, routing_decision, rule_version)
  VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $8, '{}', 'test') RETURNING id`;

interface EventRow {
  eventId?: string;
  action?: string;
  occurrence?: string;
  tier?: string;
  by?: string;
  value?: string | null;
  currency?: string | null;
}

const eventParams = (leadId: string, e: EventRow = {}) => [
  leadId,
  e.eventId ?? HASH,
  e.action ?? "sql_accepted",
  e.occurrence ?? "",
  e.tier ?? "primary",
  e.by ?? "person",
  e.value ?? null,
  e.currency ?? null,
];

describe("lead.synthetic_key", () => {
  it("is unique within a portal, not across portals", async () => {
    const insert = `INSERT INTO lead (source, submitted_at, submitted_time_zone, submitted_at_local,
        hubspot_portal_id, hubspot_contact_id, synthetic_key)
      VALUES ('hubspot_direct', now(), 'UTC', 'x', $1, $2, 'rules-key-1')`;
    expect(await violation(insert, [900000801, 1])).toBeNull();
    expect(await violation(insert, [900000802, 1])).toBeNull();
    expect(await violation(insert, [900000801, 2])).toBe(
      "lead_hubspot_portal_id_synthetic_key_key",
    );
  });

  it("takes a session handle that has no stored session", async () => {
    await expect(lead(UUID)).resolves.toBeDefined();
  });
});

describe("conversion_event", () => {
  it("agrees with @repo/core on the actions, which repeat and which may be primary", async () => {
    const { rows } = await client.query<{ value: string }>(
      "SELECT unnest(enum_range(NULL::conversion_action))::text AS value",
    );
    expect(rows.map((r) => r.value)).toEqual(Object.keys(CONVERSION_ACTIONS));
    const leadId = await lead();
    for (const [name, spec] of Object.entries(CONVERSION_ACTIONS)) {
      const action = name as keyof typeof CONVERSION_ACTIONS;
      const occurrence = spec.repeatable ? "booking-1" : "";
      const eventId = conversionEventId({ leadId, action, occurrenceKey: occurrence });
      expect(
        await violation(insertEvent, eventParams(leadId, { action, occurrence, eventId })),
        action,
      ).toBe(spec.primaryEligible ? null : "conversion_event_primary_is_a_sales_outcome");
    }
  });

  it("never lets an agent-approved event be primary", async () => {
    const leadId = await lead();
    expect(
      await violation(insertEvent, eventParams(leadId, { action: "mql", by: "agent_approved" })),
    ).toMatch(/conversion_event_(agent_never_primary|primary_is_a_sales_outcome)/);
    expect(
      await violation(
        insertEvent,
        eventParams(leadId, { action: "mql", by: "agent_approved", tier: "secondary" }),
      ),
    ).toBeNull();
  });

  it("takes a primary event only for a sales outcome a person (or the simulator) recorded", async () => {
    const leadId = await lead();
    for (const e of [{ by: "website" }, { by: "call_tracking" }, { action: "mql" }]) {
      expect(await violation(insertEvent, eventParams(leadId, e)), JSON.stringify(e)).toBe(
        "conversion_event_primary_is_a_sales_outcome",
      );
    }
    expect(await violation(insertEvent, eventParams(leadId, { by: "simulated_sales" }))).toBeNull();
  });

  it("needs an occurrence key exactly for repeatable actions", async () => {
    const leadId = await lead();
    expect(await violation(insertEvent, eventParams(leadId, { action: "showed" }))).toBe(
      "conversion_event_occurrence_key",
    );
    expect(await violation(insertEvent, eventParams(leadId, { occurrence: "deal-1" }))).toBe(
      "conversion_event_occurrence_key",
    );
    expect(
      await violation(
        insertEvent,
        eventParams(leadId, { action: "showed", occurrence: "booking-1" }),
      ),
    ).toBeNull();
  });

  it("counts a once-per-lead action once, and each event ID once", async () => {
    const leadId = await lead();
    expect(await violation(insertEvent, eventParams(leadId))).toBeNull();
    expect(await violation(insertEvent, eventParams(leadId, { eventId: OTHER_HASH }))).toBe(
      "conversion_event_lead_id_action_occurrence_key_key",
    );
    expect(await violation(insertEvent, eventParams(leadId, { action: "verified" }))).toBe(
      "conversion_event_event_id_key",
    );
  });

  it("takes a browser UUID as the event ID only for the website lead", async () => {
    const leadId = await lead();
    expect(await violation(insertEvent, eventParams(leadId, { eventId: UUID }))).toBe(
      "conversion_event_event_id_format",
    );
    expect(
      await violation(
        insertEvent,
        eventParams(leadId, { eventId: UUID, action: "lead", tier: "secondary", by: "website" }),
      ),
    ).toBeNull();
  });

  it("keeps value and currency together", async () => {
    const leadId = await lead();
    for (const e of [{ value: "10.00" }, { currency: "USD" }, { value: "1", currency: "usd" }]) {
      expect(await violation(insertEvent, eventParams(leadId, e)), JSON.stringify(e)).toBe(
        "conversion_event_value_with_currency",
      );
    }
    expect(
      await violation(insertEvent, eventParams(leadId, { value: "360.00", currency: "USD" })),
    ).toBeNull();
  });
});

describe("the delivery ledger", () => {
  const insertAttempt = `INSERT INTO delivery_attempt (conversion_event_id, destination, attempt_number,
      mode, request_redacted, http_status, status, started_at, finished_at)
    VALUES ($1, 'google', $2, 'ingest', '{}', $3, $4, now(), now())`;

  it("is append-only", async () => {
    const eventId = await id(insertEvent, eventParams(await lead()));
    await client.query(insertAttempt, [eventId, 1, null, "unknown"]);
    for (const sql of [
      "UPDATE delivery_attempt SET status = 'accepted', http_status = 200",
      "DELETE FROM delivery_attempt",
      "TRUNCATE delivery_attempt",
    ]) {
      expect(await violation(sql), sql).toBe("delivery_attempt_append_only");
    }
  });

  it("can't call an unanswered send accepted, or record a withheld one as an attempt", async () => {
    const eventId = await id(insertEvent, eventParams(await lead()));
    expect(await violation(insertAttempt, [eventId, 1, null, "accepted"])).toBe(
      "delivery_attempt_accepted_was_answered",
    );
    expect(await violation(insertAttempt, [eventId, 1, 500, "accepted"])).toBe(
      "delivery_attempt_accepted_was_answered",
    );
    expect(await violation(insertAttempt, [eventId, 1, null, "not_sent_policy"])).toBe(
      "delivery_attempt_was_sent",
    );
    expect(await violation(insertAttempt, [eventId, 1, null, "unknown"])).toBeNull();
    expect(await violation(insertAttempt, [eventId, 1, 200, "accepted"])).toBe(
      "delivery_attempt_conversion_event_id_destination_attempt_nu_key",
    );
  });

  it("needs a reason for every state but accepted and pending, and a rule for a policy one", async () => {
    const eventId = await id(insertEvent, eventParams(await lead()));
    const insert = `INSERT INTO delivery_status (conversion_event_id, destination, state, reason,
        rule_version) VALUES ($1, $2, $3, $4, $5)`;
    expect(await violation(insert, [eventId, "google", "unknown", null, null])).toBe(
      "delivery_status_reason_required",
    );
    expect(await violation(insert, [eventId, "google", "not_sent_policy", "denied", null])).toBe(
      "delivery_status_policy_has_rule",
    );
    expect(await violation(insert, [eventId, "google", "pending", null, null])).toBeNull();
    expect(
      await violation(insert, [eventId, "meta", "not_sent_policy", "denied", "r1"]),
    ).toBeNull();
  });
});

describe("consent_record", () => {
  const insert = `INSERT INTO consent_record (session_id, ad_storage, analytics_storage, ad_user_data,
      ad_personalization, gpc, source, recorded_at)
    VALUES ($1, 'denied', 'denied', 'unspecified', 'denied', true, $2, now())`;

  it("needs a session or a lead, and a known source", async () => {
    expect(await violation(insert, [null, "banner"])).toBe("consent_record_has_subject");
    expect(await violation(insert, [UUID, "guess"])).toBe("consent_record_source_known");
    expect(await violation(insert, [UUID, "banner"])).toBeNull();
  });

  it("is append-only", async () => {
    await client.query(insert, [UUID, "banner"]);
    for (const sql of [
      "UPDATE consent_record SET ad_user_data = 'granted'",
      "DELETE FROM consent_record",
      "TRUNCATE consent_record",
    ]) {
      expect(await violation(sql), sql).toBe("consent_record_append_only");
    }
  });
});

describe("a privacy deletion", () => {
  const insertIdentifier = `INSERT INTO identifier (lead_id, type, normalized_for, sha256)
    VALUES ($1, 'email', $2, $3)`;
  const purge = `UPDATE lead SET email = NULL, pii_purged_at = now() WHERE id = $1`;

  it("deletes the hashes, clears the session's identifying columns, and refuses new hashes", async () => {
    const sessionId = await session();
    const leadId = await lead(sessionId);
    await client.query(insertIdentifier, [leadId, "google", HASH]);
    await client.query(insertIdentifier, [leadId, "meta", HASH]);
    await client.query(insertIdentifier, [leadId, "tiktok", HASH]);
    await client.query(
      "UPDATE attribution_session SET msclkid = 'synthetic-msclkid-1', ttclid = 'synthetic-ttclid-1' WHERE id = $1",
      [sessionId],
    );
    expect(await violation(insertIdentifier, [leadId, "meta", "not-a-hash"])).toBe(
      "identifier_sha256_format",
    );

    await client.query(purge, [leadId]);

    const left = await client.query("SELECT 1 FROM identifier WHERE lead_id = $1", [leadId]);
    expect(left.rowCount).toBe(0);
    const { rows } = await client.query("SELECT * FROM attribution_session WHERE id = $1", [
      sessionId,
    ]);
    expect(rows[0]).toMatchObject({
      landing_url: null,
      gclid: null,
      fbp: null,
      msclkid: null,
      ttclid: null,
      user_agent: null,
      utm_source: "google",
    });
    expect(rows[0]?.pii_purged_at).toBeInstanceOf(Date);
    expect(await violation(insertIdentifier, [leadId, "google", HASH])).toBe(
      "identifier_lead_not_purged",
    );
    // A later gap-fill can't put anything back.
    expect(
      await violation("UPDATE attribution_session SET gclid = 'x' WHERE id = $1", [sessionId]),
    ).toBe("attribution_session_pii_purged");
    expect(
      await violation("UPDATE attribution_session SET ttclid = 'x' WHERE id = $1", [sessionId]),
    ).toBe("attribution_session_pii_purged");
  });
});

describe("corrections", () => {
  const insertBatch = `INSERT INTO correction_batch (destination, path, rule_version, decision,
      approver, decided_at, submitted_at)
    VALUES ($1, $2, 'test', $3, $4, $5, $6) RETURNING id`;
  const now = new Date();

  it("submits only an approved batch, and corrects nothing on Meta", async () => {
    expect(await violation(insertBatch, ["google", "ui_file", null, null, null, now])).toBe(
      "correction_batch_submitted_after_approval",
    );
    expect(await violation(insertBatch, ["google", "ui_file", "rejected", "a", now, now])).toBe(
      "correction_batch_submitted_after_approval",
    );
    expect(await violation(insertBatch, ["meta", "ui_file", null, null, null, null])).toBe(
      "correction_batch_path_for_destination",
    );
    expect(
      await violation(insertBatch, ["google", "ui_file", "approved", "a", now, now]),
    ).toBeNull();
  });

  it("carries a corrected total exactly for a restatement", async () => {
    const eventId = await id(insertEvent, eventParams(await lead()));
    const batchId = await id(insertBatch, ["google", "data_manager", null, null, null, null]);
    const insert = `INSERT INTO correction_item (batch_id, conversion_event_id, kind, reason,
        restated_value, currency) VALUES ($1, $2, $3, 'refund', $4, $5)`;
    expect(await violation(insert, [batchId, eventId, "restate", null, null])).toBe(
      "correction_item_restated_total",
    );
    expect(await violation(insert, [batchId, eventId, "retract", "1", "USD"])).toBe(
      "correction_item_restated_total",
    );
    expect(await violation(insert, [batchId, eventId, "restate", "270", "USD"])).toBeNull();
  });
});

describe("reconciliation", () => {
  it("gives every gap a reason, every policy exclusion a rule, and a completed run its gap", async () => {
    expect(
      await violation(`INSERT INTO reconciliation_run (click_date_from, click_date_to, time_zone,
          rule_version, status) VALUES ('2026-11-01', '2026-11-02', 'UTC', 'r', 'completed')`),
    ).toBe("reconciliation_run_completed_has_gap");
    const runId =
      await id(`INSERT INTO reconciliation_run (click_date_from, click_date_to, time_zone,
        rule_version) VALUES ('2026-11-01', '2026-11-02', 'UTC', 'r') RETURNING id`);
    const insert = `INSERT INTO reconciliation_row (run_id, click_date, action, destination, hop,
        bucket, reason, rule_version, count)
      VALUES ($1, '2026-11-01', 'all', 'all', 'leads', $2, $3, $4, 1)`;
    expect(await violation(insert, [runId, "passed", "why", null])).toBe(
      "reconciliation_row_gap_has_reason",
    );
    expect(await violation(insert, [runId, "lost_or_pending", "", null])).toBe(
      "reconciliation_row_gap_has_reason",
    );
    expect(await violation(insert, [runId, "excluded_by_policy", "denied", null])).toBe(
      "reconciliation_row_policy_has_rule",
    );
    expect(await violation(insert, [runId, "passed", "", null])).toBeNull();
    expect(await violation(insert, [runId, "excluded_by_policy", "denied", "r1"])).toBeNull();
  });
});

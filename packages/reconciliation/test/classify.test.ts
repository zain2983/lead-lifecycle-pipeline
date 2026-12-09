import { gohighlevelConfig } from "@repo/crm-gohighlevel";
import { describe, expect, it } from "vitest";
import {
  aggregate,
  classify,
  type Facts,
  type GoHighLevelChangeFact,
  isDate,
  isImmature,
  reasonInfo,
  skipReason,
  unaccountedRecords,
} from "../src/index.ts";

const NOW = new Date("2026-11-30T12:00:00Z");
const earlier = new Date("2026-11-20T10:00:00Z");

const EMPTY: Facts = {
  sessions: [],
  leads: [],
  changes: [],
  events: [],
  salesforce: [],
  gohighlevel: [],
  jobs: [],
  counts: { sessions: 0, leads: 0, changes: 0, salesforce: 0, gohighlevel: 0, events: 0 },
  jobsAvailable: true,
};

type Status = { state: string; reason?: string | null; ruleVersion?: string | null };
type Attempt = { mode?: string; status?: string; errorClass?: string | null };

/** One conversion with a Meta ledger row; Google has its own policy row so only Meta varies. */
function one(status: Status | null, attempts: Attempt[] = [], job?: { state: string }): Facts {
  const row = (destination: string, s: Status) => ({
    destination,
    reason: null,
    ruleVersion: null,
    updatedAt: earlier,
    ...s,
  });
  const event = {
    id: "e1",
    leadId: "l1",
    action: "lead",
    recordedBy: "website",
    crmEventId: null,
    clickAt: null,
    eventTime: earlier,
    ruleVersion: "routing-1",
    deliveryStatuses: [
      row("google", { state: "not_sent_policy", reason: "no_click_id", ruleVersion: "routing-1" }),
      ...(status ? [row("meta", status)] : []),
    ],
    deliveryAttempts: attempts.map((a) => ({
      destination: "meta",
      mode: "test_event",
      status: "accepted",
      errorClass: null,
      ...a,
    })),
    deliveryChecks: [],
  };
  return {
    ...EMPTY,
    events: [event as never],
    jobs: job
      ? [
          {
            queue: "conversion-meta",
            state: job.state,
            deadLetter: false,
            data: { conversionEventId: "e1" },
            output: null,
          },
        ]
      : [],
  };
}

function meta(facts: Facts) {
  const result = classify(facts, { timeZone: "UTC", now: NOW });
  const placed = result.placements.filter((p) => p.destination === "meta");
  const last = placed.find((p) => p.bucket !== "passed");
  return {
    hops: placed.map((p) => p.hop),
    stopped: last ? `${last.hop} ${last.bucket} ${last.reason}` : "passed",
    unexplained: result.unexplained.filter((u) => u.destination === "meta").map((u) => u.why),
  };
}

describe("where a delivery stops", () => {
  const cases: [string, Facts, string][] = [
    ["accepted with a send", one({ state: "accepted" }, [{}]), "passed"],
    [
      "a timeout",
      one({ state: "unknown", reason: "timeout" }, [{ status: "unknown" }]),
      "sent lost_or_pending timeout_unknown",
    ],
    [
      "a timeout whose job gave up",
      one({ state: "unknown", reason: "timeout" }, [{ status: "unknown" }], { state: "failed" }),
      "sent lost_or_pending dead_lettered",
    ],
    [
      "a refusal, with its class",
      one({ state: "rejected", reason: "nope" }, [{ status: "rejected", errorClass: "bad_data" }]),
      "sent lost_or_pending rejected:bad_data",
    ],
    [
      "our own check",
      one({ state: "rejected", reason: "local_validation: user_data is empty" }),
      "conversion_events lost_or_pending local_validation",
    ],
    [
      "no credentials, with a job waiting",
      one({ state: "pending", reason: "waiting_for_credentials" }, [], { state: "created" }),
      "conversion_events lost_or_pending waiting_for_credentials",
    ],
    [
      "a retry",
      one(
        { state: "pending", reason: "rate_limited: slow down" },
        [{ errorClass: "rate_limited" }],
        {
          state: "retry",
        },
      ),
      "sent lost_or_pending retrying:rate_limited",
    ],
    [
      "a refused token, with nothing sent",
      one({ state: "rejected", reason: "auth: invalid_grant" }),
      "sent lost_or_pending rejected:auth",
    ],
    [
      "an unanswered send whose retry was refused",
      one({ state: "unknown", reason: "unknown; retry refused: config: x" }, [
        { status: "unknown" },
      ]),
      "sent lost_or_pending unknown_retry_refused",
    ],
    [
      "a reopened row",
      one({ state: "pending", reason: "reopened: nope" }, [], { state: "created" }),
      "conversion_events lost_or_pending reopened",
    ],
    [
      "a lead being retracted",
      one({ state: "not_sent_policy", reason: "lead_retracted", ruleVersion: "disposition-1" }),
      "conversion_events excluded_by_policy lead_retracted",
    ],
    [
      "a state a later phase adds",
      one({ state: "held_for_review", reason: "x" }),
      "sent lost_or_pending unrecognised_state:held_for_review",
    ],
  ];
  it.each(cases)("%s", (_, facts, expected) => {
    expect(meta(facts)).toMatchObject({ stopped: expected, unexplained: [] });
  });

  it.each([
    ["accepted with nothing sent", one({ state: "accepted" })],
    ["pending with no job", one({ state: "pending", reason: "waiting_for_credentials" })],
    ["no status and no job", one(null)],
  ])("calls it unexplained: %s", (_, facts) => {
    expect(meta(facts).unexplained).toHaveLength(1);
  });

  it("counts a policy exclusion with its rule version", () => {
    const rows = classify(one({ state: "accepted" }, [{}]), { timeZone: "UTC", now: NOW });
    expect(rows.placements.find((p) => p.destination === "google")).toMatchObject({
      bucket: "excluded_by_policy",
      reason: "no_click_id",
      ruleVersion: "routing-1",
    });
  });

  it("notices a record the database counted that nothing looked at", () => {
    const facts = { ...EMPTY, counts: { ...EMPTY.counts, leads: 2 } };
    const result = classify(facts, { timeZone: "UTC", now: NOW });
    expect(unaccountedRecords(facts, result)).toEqual({ leads: 2 });
  });
});

describe("a GoHighLevel change with no conversion", () => {
  const config = gohighlevelConfig({ locationIds: "loc", sqlStageIds: "s-sql" });
  const change = (over: Partial<GoHighLevelChangeFact> = {}): Facts => ({
    ...EMPTY,
    gohighlevel: [
      {
        id: 7n,
        eventType: "OpportunityStageUpdate",
        pipelineId: "p",
        pipelineStageId: "s-sql",
        status: "open",
        occurredAt: earlier,
        leadId: null,
        outcome: null,
        conversionEventId: null,
        ...over,
      },
    ],
    counts: { ...EMPTY.counts, gohighlevel: 1 },
  });
  const run = (facts: Facts, options: { config?: typeof config } = { config }) =>
    classify(facts, { timeZone: "UTC", now: NOW, gohighlevel: options.config });
  const placed = (facts: Facts) => {
    const [p] = run(facts).placements;
    return [p?.recordId, p?.bucket, p?.reason];
  };

  it("puts each recorded outcome in its bucket", () => {
    for (const [outcome, bucket, reason] of [
      ["own_change", "excluded_by_policy", "own_change"],
      ["not_a_sales_pipeline", "excluded_by_policy", "not_a_sales_pipeline"],
      ["no_stage_change", "excluded_by_policy", "no_rule_for_change"],
      ["privacy_deleted", "excluded_by_policy", "privacy_deleted"],
      ["not_linked", "lost_or_pending", "gohighlevel_contact_not_linked"],
      ["field_missing", "lost_or_pending", "gohighlevel_field_missing"],
      ["no_site", "lost_or_pending", "no_site"],
    ] as const) {
      expect(placed(change({ outcome }))).toEqual(["ghl:7", bucket, reason]);
      expect(reasonInfo(reason).todo, reason).toBeTruthy();
    }
  });

  it("takes the job's word before the row has one, and shows a dead-lettered job", () => {
    const job = (state: string, output: Record<string, unknown> | null = null) => ({
      ...change(),
      jobs: [
        {
          queue: "conversion-record",
          state,
          deadLetter: false,
          data: { ghlChangeId: "7" },
          output,
        },
      ],
    });
    expect(placed(job("created"))[2]).toBe("recording_pending");
    expect(placed(job("failed", { errorClass: "auth" }))[2]).toBe("recording_dead_lettered:auth");
    // A Salesforce job with the same number explains nothing here.
    const foreign = job("created");
    foreign.jobs = foreign.jobs.map((j) => ({ ...j, data: { changeId: "7" } as never }));
    expect(run(foreign).unexplained).toHaveLength(1);
  });

  it("reports a stage change nothing explains, with or without the settings", () => {
    expect(run(change()).unexplained).toMatchObject([{ recordId: "ghl:7" }]);
    expect(run(change(), {}).unexplained[0]?.why).toContain("no GoHighLevel settings");
    // A change that sets no stage is explained by the settings; one that lacks the field is not.
    expect(placed(change({ pipelineStageId: "other" }))[2]).toBe("no_rule_for_change");
    expect(run(change({ pipelineStageId: null })).unexplained).toHaveLength(1);
  });

  it("is counted against the database's count", () => {
    const facts = change({ outcome: "own_change" });
    expect(unaccountedRecords(facts, run(facts))).toEqual({});
    const short = { ...facts, counts: { ...facts.counts, gohighlevel: 2 } };
    expect(unaccountedRecords(short, run(short))).toEqual({ stage_events: 1 });
  });
});

describe("counting rules", () => {
  it("never carries a value from a record into a reason", () => {
    expect(skipReason("something new about synthetic.person@example.com").reason).toMatch(
      /^recording_failed:[a-z_]+$/,
    );
    expect(skipReason("odd_thing: synthetic@example.com").reason).toBe(
      "recording_failed:odd_thing",
    );
    expect(reasonInfo("pending:new_reason").todo).toContain("Add it");
  });

  it("flags a day younger than the action's lag", () => {
    expect(isImmature("2026-11-29", 1, NOW, "UTC")).toBe(true);
    expect(isImmature("2026-11-28", 1, NOW, "UTC")).toBe(false);
    const row = (clickDate: string, action: string) =>
      aggregate(
        [
          {
            hop: "stage_events",
            clickDate,
            action,
            destination: "all",
            bucket: "passed",
            reason: "",
            ruleVersion: null,
            recordId: "1",
          },
        ],
        { now: NOW, timeZone: "UTC" },
      )[0];
    expect(row("2026-11-10", "closed_won")?.immature).toBe(true);
    expect(row("2026-11-10", "mql")?.immature).toBe(false);
  });

  it("accepts real dates only", () => {
    expect(isDate("2026-02-28")).toBe(true);
    expect(isDate("2026-02-30")).toBe(false);
    expect(isDate("yesterday")).toBe(false);
  });
});

describe("a click ID that consent kept us from storing", () => {
  it("is an expected consent outcome, described like a refusal", () => {
    const refused = reasonInfo("click_ids_not_kept");
    expect(refused.todo).toBe(reasonInfo("consent_denied").todo);
    expect(refused.plain).toMatch(/refused|Global Privacy Control/);
    const result = classify(
      one({ state: "not_sent_policy", reason: "click_ids_not_kept", ruleVersion: "routing-5" }),
      { timeZone: "UTC", now: NOW },
    );
    expect(result.placements).toContainEqual(
      expect.objectContaining({
        destination: "meta",
        bucket: "excluded_by_policy",
        reason: "click_ids_not_kept",
      }),
    );
  });
});

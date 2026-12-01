import { describe, expect, it } from "vitest";
import { classify, type Facts, unaccountedRecords } from "../src/index.ts";

/**
 * QA pass 2 (correctness): plant a loss and require the report to say so. A reconciliation that finds
 * "unexplained gap = 0" only means something if these cannot slip through as `passed`.
 */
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

const lead = {
  id: "l1",
  site: { id: "s1", key: "demo", vertical: "b2b_saas", sensitive: false },
  sessionId: null,
  source: "web_form" as const,
  submittedAt: earlier,
  clickAt: null,
  portalId: null,
  targetPortalId: null,
  contactId: null,
  purged: false,
  disposition: null,
  repeatSubmission: false,
  agentRuns: 0,
};

function conversion(over: {
  status?: { state: string; reason?: string | null } | null;
  attempts?: { mode: string; status: string; destination?: string }[];
}): Facts {
  const attempts = over.attempts ?? [];
  const event = {
    id: "e1",
    leadId: "l1",
    action: "lead",
    recordedBy: "website",
    crmEventId: null,
    clickAt: null,
    eventTime: earlier,
    ruleVersion: "routing-4",
    deliveryStatuses: [
      ...(over.status
        ? [
            {
              destination: "meta",
              reason: null,
              ruleVersion: null,
              updatedAt: earlier,
              ...over.status,
            },
          ]
        : []),
      ...["google", "microsoft", "tiktok"].map((destination) => ({
        destination,
        state: "not_sent_policy",
        reason: "no_click_id",
        ruleVersion: "routing-4",
        updatedAt: earlier,
      })),
    ],
    deliveryAttempts: attempts.map((a) => ({ destination: "meta", errorClass: null, ...a })),
    deliveryChecks: [],
  };
  return { ...EMPTY, leads: [lead], events: [event as never] };
}

const unexplained = (facts: Facts) => classify(facts, { timeZone: "UTC", now: NOW }).unexplained;

describe("a planted loss is reported, not passed", () => {
  it("an accepted row whose only attempt was a validate-only call", () => {
    // Google's validateOnly never ingests: calling it delivered would hide a loss.
    const facts = conversion({
      status: { state: "accepted" },
      attempts: [{ mode: "validate_only", status: "accepted" }],
    });
    expect(unexplained(facts)).toHaveLength(1);
  });

  it("an accepted row whose accepted attempt belongs to another destination", () => {
    const facts = conversion({
      status: { state: "accepted" },
      attempts: [{ mode: "ingest", status: "accepted", destination: "google" }],
    });
    expect(unexplained(facts).map((u) => u.destination)).toEqual(["meta"]);
  });

  it("a conversion whose Meta ledger row was never written, with no job left", () => {
    expect(unexplained(conversion({ status: null }))).toHaveLength(1);
  });

  it("a form lead whose website conversion is missing", () => {
    const facts = { ...conversion({ status: { state: "accepted" } }), events: [] };
    expect(unexplained(facts).length).toBeGreaterThan(0);
  });

  it("a lead the loader dropped but the database counted", () => {
    const facts = { ...EMPTY, counts: { ...EMPTY.counts, leads: 1 } };
    const result = classify(facts, { timeZone: "UTC", now: NOW });
    expect(unaccountedRecords(facts, result)).toEqual({ leads: 1 });
  });
});

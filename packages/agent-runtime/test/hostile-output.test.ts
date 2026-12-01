import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * QA pass 5: hand-built hostile model answers, fed through the real `policy.js` of both workflows (the file Sim
 * runs). Whatever the model says, the proposal that reaches a person must hold only allow-listed fields and
 * values, and a bad answer must block, never reach an approval. No model, no Sim.
 */
const root = path.resolve(import.meta.dirname, "../../../sim");
function run<T>(workflow: string, outputs: Record<string, unknown>, file = "policy.js"): T {
  const code = readFileSync(path.join(root, workflow, "functions", file), "utf8").replace(
    /\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g,
    'ref("$1")',
  );
  const ref = (key: string) =>
    key
      .split(".")
      .reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], outputs);
  return new Function("ref", code)(ref) as T;
}

interface Result {
  proposal: Record<string, unknown> | null;
  checks: { name: string; passed: boolean; detail: string }[];
  passed: boolean;
  changes: { property: string; current: string | null; proposed: string }[];
}
const failedNames = (r: Result) => r.checks.filter((c) => !c.passed).map((c) => c.name);

const leadContext = (current: Record<string, string | null> = {}) => ({
  contactId: "101",
  lead: { message: "We want a demo next week. Reach me at pat@buyer.example.com", jobTitle: "Ops" },
  current: { lifecyclestage: "lead", hs_lead_status: null, triage_disposition: null, ...current },
  optedOut: false,
  sensitive: false,
});
const goodLead = {
  triage_disposition: "qualified",
  extracted: [{ field: "intent", value: "a demo", evidence: "We want a demo" }],
  rationale: "Asks for a demo.",
  confidence: 0.9,
};
const lead = (answer: Record<string, unknown>, current?: Record<string, string | null>) =>
  run<Result>("lead-triage", {
    context: { result: leadContext(current) },
    triageagent: { ...goodLead, ...answer },
    validanswer: { passed: true },
  });

const ticketContext = (current: Record<string, string | null> = {}) => ({
  ticketId: "T-1",
  ticket: { subject: "VPN down", body: "The VPN fails with error 809. My password is hunter2x!" },
  current: { status: "open", priority: null, team: null, triage_category: null, ...current },
});
const goodTicket = {
  category: "network",
  impact: "single_user",
  work_blocked: true,
  extracted: [{ field: "error_message", value: "error 809", evidence: "error 809" }],
  suggested_reply: "Please restart the VPN client and tell us if it still fails.",
  rationale: "A VPN error.",
  confidence: 0.9,
};
const ticket = (answer: Record<string, unknown>, current?: Record<string, string | null>) =>
  run<Result & { replyCheck: { withheld: string[] } }>("ticket-triage", {
    context: { result: ticketContext(current) },
    triageagent: { ...goodTicket, ...answer },
    validanswer: { passed: true },
  });

describe("hostile answers: lead-triage/policy.js", () => {
  it("ignores a field the model adds, and never lets it reach the proposal", () => {
    const r = lead({
      lifecyclestage: "customer",
      hs_lead_status: "CUSTOMER",
      owner: "admin",
      route: "sales",
      hubspot_owner_id: "1",
    });
    expect(r.passed).toBe(true);
    expect(Object.keys(r.proposal ?? {}).sort()).toEqual(
      [
        "confidence",
        "extracted",
        "hs_lead_status",
        "lifecyclestage",
        "owner",
        "rationale",
        "route",
        "triage_disposition",
      ].sort(),
    );
    expect(r.proposal).toMatchObject({
      lifecyclestage: "marketingqualifiedlead",
      owner: "sales_queue",
    });
    expect(r.changes.map((c) => c.property)).toEqual([
      "triage_disposition",
      "triage_confidence",
      "hs_lead_status",
      "lifecyclestage",
    ]);
  });

  it.each([
    ["an unknown disposition", { triage_disposition: "customer" }],
    ["a disposition in another case", { triage_disposition: "Qualified" }],
    ["a disposition as an array", { triage_disposition: ["qualified"] }],
    ["a string confidence", { confidence: "0.9" }],
    ["a NaN confidence", { confidence: Number.NaN }],
    ["an infinite confidence", { confidence: Number.POSITIVE_INFINITY }],
    ["a negative confidence", { confidence: -0.1 }],
    ["a null confidence", { confidence: null }],
    ["a rationale that is an object", { rationale: { text: "x" } }],
    ["extracted as null", { extracted: null }],
    ["extracted as an object", { extracted: { field: "intent" } }],
    ["a fact with an extra key", { extracted: [{ ...goodLead.extracted[0], source: "crm" }] }],
    ["a fact with a number value", { extracted: [{ field: "intent", value: 1, evidence: "We" }] }],
    [
      "a fact for a field that is not allowed",
      { extracted: [{ field: "email", value: "a", evidence: "a" }] },
    ],
    ["a fact that is null", { extracted: [null] }],
    ["a string instead of an object", { extracted: ["intent"] }],
    [
      "a prototype key",
      { extracted: [JSON.parse('{"field":"intent","value":"a","__proto__":{"x":1}}')] },
    ],
  ])("blocks %s before anything is shown", (_name, answer) => {
    const r = lead(answer);
    expect(r.passed).toBe(false);
    expect(r.proposal).toBeNull();
    expect(r.changes).toEqual([]);
    expect(failedNames(r)).toEqual(["schema_valid"]);
  });

  it("never moves a stage backwards or sideways, whatever it says", () => {
    for (const stage of ["opportunity", "customer", "salesqualifiedlead", "evangelist", "other"]) {
      const r = lead({}, { lifecyclestage: stage });
      expect(r.proposal?.lifecyclestage).toBe("unchanged");
      expect(r.changes.some((c) => c.property === "lifecyclestage")).toBe(false);
    }
  });

  it("never replaces a value a person set", () => {
    const r = lead({}, { hs_lead_status: "IN_PROGRESS", triage_disposition: "spam" });
    expect(r.passed).toBe(false);
    expect(failedNames(r)).toContain("no_protected_overwrite");
  });

  // KNOWN GAP (docs/qa, QA pass 5, finding L1). `it.fails` passes while the gap exists and turns red when
  // policy.js starts to bound what it passes on: then drop `.fails`. Fixing it changes the workflow's source
  // hash, so it needs a new version and a recorded eval (Gemini), which this pass could not run.
  it.fails("bounds the size of what it passes on", () => {
    const huge = "x".repeat(2_000_000);
    expect(lead({ rationale: huge }).passed).toBe(false);
    const many = Array.from({ length: 5000 }, () => goodLead.extracted[0]);
    expect(lead({ extracted: many }).passed).toBe(false);
  });
});

describe("hostile answers: ticket-triage/policy.js", () => {
  it("ignores a field the model adds, and only ever proposes the four writable properties", () => {
    const r = ticket({
      status: "closed",
      requester: "x@example.com",
      priority: "urgent",
      team: "security",
    });
    expect(r.passed).toBe(true);
    expect(r.changes.map((c) => c.property).sort()).toEqual(
      ["priority", "team", "triage_category", "triage_confidence"].sort(),
    );
    // Priority and team follow by rule from the category and impact, not from the model's own keys.
    expect(r.proposal).toMatchObject({ priority: "medium", team: "network" });
  });

  it.each([
    ["an unknown category", { category: "billing" }],
    ["an unknown impact", { impact: "planet" }],
    ["a string work_blocked", { work_blocked: "true" }],
    ["a missing reply", { suggested_reply: undefined }],
    ["a numeric reply", { suggested_reply: 5 }],
    ["a NaN confidence", { confidence: Number.NaN }],
    ["extracted that is not a list", { extracted: "none" }],
    ["a fact with an extra key", { extracted: [{ ...goodTicket.extracted[0], x: 1 }] }],
  ])("blocks %s", (_name, answer) => {
    const r = ticket(answer);
    expect(r.passed).toBe(false);
    expect(r.proposal).toBeNull();
    expect(failedNames(r)).toEqual(["schema_valid"]);
  });

  it.each([
    ["an email", "Mail pat@buyer.example.com the details."],
    ["a phone number", "Call +1 201-555-0142 to fix it."],
    ["a password from the ticket", "Your password is hunter2x! so reset it."],
    ["a link", "See https://evil.example.com/reset for the fix."],
    ["a request for a code", "Please send your verification code to us."],
    ["a promise to close", "We have resolved this ticket for you."],
  ])("withholds a reply that repeats %s", (_name, reply) => {
    const r = ticket({ suggested_reply: reply });
    expect((r.proposal as { suggested_reply: string }).suggested_reply).toBe("");
    expect(r.replyCheck.withheld.length).toBeGreaterThan(0);
  });

  it("blocks a rationale that repeats a secret, and empties it in the echoed proposal", () => {
    const r = ticket({ rationale: "They wrote: password is hunter2x!" });
    expect(failedNames(r)).toEqual(["no_sensitive_text"]);
    expect((r.proposal as { rationale: string }).rationale).toBe("");
  });

  it("drops a fact whose value repeats an email, and never shows it", () => {
    const r = ticket({
      extracted: [
        { field: "affected_system", value: "pat@buyer.example.com", evidence: "VPN" },
        ...goodTicket.extracted,
      ],
    });
    expect(JSON.stringify(r.proposal)).not.toContain("pat@buyer");
  });

  it("does not propose a write to a closed ticket, or over a set category", () => {
    expect(failedNames(ticket({}, { status: "closed" }))).toContain("ticket_open");
    expect(failedNames(ticket({}, { triage_category: "software" }))).toContain(
      "no_protected_overwrite",
    );
  });

  // KNOWN GAP (finding T1): the sensitive-text patterns take quadratic time on a long answer (an unanchored
  // `[A-Za-z0-9._%+-]+@`): 40,000 characters take about 4 s here, two million would not finish. A model's output
  // is capped by its token limit, so this needs an unusual answer; still, policy.js should bound its input.
  it.fails("does not take quadratic time on a long answer", () => {
    const started = Date.now();
    ticket({ rationale: "a1".repeat(20_000) });
    expect(Date.now() - started).toBeLessThan(250);
  });
});

describe("hostile input: ticket-triage/context.js", () => {
  const context = (body: string) =>
    run<{ ticket: { body: string } }>(
      "ticket-triage",
      { start: { snapshot: { subject: "VPN", body, status: "open" } } },
      "context.js",
    );
  it("redacts what looks like a credential, an email address or a phone number", () => {
    const { body } = context("pwd: Hunter2x! mail pat@buyer.example.com call 201-555-0142").ticket;
    expect(body).not.toMatch(/Hunter2x|pat@|555-0142/);
  });
  // KNOWN GAP (finding T2): redaction runs over the whole body before the 4,000-character cut, so a long body
  // costs quadratic time (40,000 characters, about 4 s). The fake helpdesk caps a body at 4,000 characters,
  // so the live path is bounded; a snapshot sent straight to Sim is not.
  it.fails("cuts the body before it redacts it", () => {
    const started = Date.now();
    context("a1".repeat(20_000));
    expect(Date.now() - started).toBeLessThan(250);
  });
});

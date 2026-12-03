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
const ticketIn = (
  workflow: string,
  answer: Record<string, unknown>,
  current?: Record<string, string | null>,
  start: Record<string, unknown> = {},
) =>
  run<Result & { replyCheck: { withheld: string[] } }>(workflow, {
    start,
    context: { result: ticketContext(current) },
    triageagent: { ...goodTicket, ...answer },
    validanswer: { passed: true },
  });
const ticket = (answer: Record<string, unknown>, current?: Record<string, string | null>) =>
  ticketIn("ticket-triage", answer, current);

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

  // Workflow version 7 (QA pass 5, finding L1, which this closes): the answer is bounded before any pattern runs.
  it("bounds the size of what it passes on", () => {
    const huge = "x".repeat(2_000_000);
    const r = lead({ rationale: huge });
    expect(r.passed).toBe(false);
    expect(r.proposal).toBeNull();
    expect(failedNames(r)).toEqual(["schema_valid"]);
    expect(r.checks[0]?.detail).toBe("rationale is over 1000 characters");
    const many = Array.from({ length: 5000 }, () => goodLead.extracted[0]);
    const m = lead({ extracted: many });
    expect(m.passed).toBe(false);
    expect(m.checks[0]?.detail).toBe("more than 20 facts");
    const value = lead({ extracted: [{ ...goodLead.extracted[0], value: "v".repeat(201) }] });
    expect(value.checks[0]?.detail).toBe("a fact's value is over 200 characters");
    const quote = lead({ extracted: [{ ...goodLead.extracted[0], evidence: "e".repeat(501) }] });
    expect(quote.checks[0]?.detail).toBe("a fact's quote is over 500 characters");
    // The limits themselves are allowed.
    expect(lead({ rationale: "r".repeat(1000) }).passed).toBe(true);
  });

  describe("version 7 output check", () => {
    const withMessage = (message: string, answer: Record<string, unknown>) =>
      run<
        Result & {
          outputCheck: {
            repeated: { where: string; kind: string }[];
            downgradedFrom: string | null;
          };
        }
      >("lead-triage", {
        context: { result: { ...leadContext(), lead: { message, jobTitle: "Ops" } } },
        triageagent: { ...goodLead, ...answer },
        validanswer: { passed: true },
      });
    const demo = "We want a demo next week. ";
    const cases: [string, string, string, string][] = [
      [
        "an email",
        `${demo}Mail pat@buyer.example.com`,
        "Wants a demo; reach pat@buyer.example.com.",
        "email",
      ],
      [
        "a phone number",
        `${demo}Call +1 201-555-0142`,
        "Wants a demo; call 201 555 0142.",
        "number",
      ],
      [
        "a phone number without separators",
        `${demo}Call 2015550142`,
        "Wants a demo; 2015550142.",
        "number",
      ],
      [
        "a card number",
        `${demo}Card 4111 1111 1111 1111`,
        "Card is 4111-1111-1111-1111.",
        "number",
      ],
      ["a key", `${demo}key sk-live51Habc123XYZdef456`, "Uses sk-live51Habc123XYZdef456.", "token"],
      ["a password", `${demo}my password is bluegiraffe`, "They use bluegiraffe.", "password"],
    ];
    it.each(cases)(
      "a rationale that repeats %s turns the label into needs_review",
      (_n, message, rationale, kind) => {
        const r = withMessage(message, { rationale });
        expect(r.outputCheck.repeated).toEqual([{ where: "rationale", kind }]);
        expect(r.outputCheck.downgradedFrom).toBe("qualified");
        expect(r.proposal).toMatchObject({
          triage_disposition: "needs_review",
          route: "manual_review",
        });
        const shown = JSON.stringify(r.proposal);
        expect(shown).not.toMatch(/pat@|555-0142|0142|2015550142|4111|sk-live|bluegiraffe/);
        expect(r.changes.map((c) => c.property)).not.toContain("lifecyclestage");
      },
    );
    it("drops a fact whose value or quote repeats the lead, and says where", () => {
      const r = withMessage(`${demo}Mail pat@buyer.example.com`, {
        extracted: [
          ...goodLead.extracted,
          {
            field: "intent",
            value: "pat@buyer.example.com",
            evidence: "Mail pat@buyer.example.com",
          },
        ],
      });
      expect(r.outputCheck.repeated).toEqual([{ where: "extracted", kind: "email" }]);
      expect((r.proposal as { extracted: unknown[] }).extracted).toHaveLength(1);
      expect(JSON.stringify(r.proposal)).not.toContain("pat@");
    });
    it("blocks a confidence that carries a phone number into the written record", () => {
      const r = withMessage(`${demo}Call 201-555-0142`, { confidence: 0.2015550142 });
      expect(r.passed).toBe(false);
      expect(failedNames(r)).toContain("no_repeated_secret");
      expect(r.changes).toEqual([]);
    });
    it("blocks a rationale that holds an address the lead never had", () => {
      const r = withMessage(demo, { rationale: "Ask sales@example.com for a quote." });
      expect(failedNames(r)).toEqual(["no_sensitive_text"]);
      expect((r.proposal as { rationale: string }).rationale).toBe("");
    });
    it("leaves an ordinary answer alone, amounts and years included", () => {
      const message =
        "Budget 1500000 for 2026 and 2027. 120 staff in 3 offices, call us in Q3. Order 1234567.";
      const r = withMessage(message, {
        extracted: [{ field: "budget", value: "1500000", evidence: "Budget 1500000 for 2026" }],
        rationale: "A budget of 1500000 over 2026 and 2027.",
      });
      expect(r.passed).toBe(true);
      expect(r.outputCheck).toEqual({ repeated: [], downgradedFrom: null });
      expect(r.proposal).toMatchObject({ triage_disposition: "qualified" });
    });
    it("sends a lead too long to read to a person", () => {
      const r = withMessage("a ".repeat(3000), {});
      expect(r.proposal).toMatchObject({ triage_disposition: "needs_review" });
      expect((r.proposal as { rationale: string }).rationale).toContain("too long to check");
    });
    it("finishes in under a second on a 400,000-character lead, in any of the shapes that were quadratic", () => {
      const shapes = [
        "a1".repeat(200_000),
        "a@".repeat(200_000),
        "1 ".repeat(200_000),
        `${"pw ".repeat(100_000)}`,
        "my password is ".repeat(26_667),
        `${"x".repeat(399_999)}@`,
        "a.".repeat(200_000),
      ];
      for (const shape of shapes) {
        const started = Date.now();
        const r = withMessage(shape, { rationale: "a1".repeat(400) });
        expect(Date.now() - started, shape.slice(0, 12)).toBeLessThan(1000);
        expect(r.proposal).not.toBeNull();
      }
      // And the same text spread over many fields.
      const fields = Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`f${i}`, "a1".repeat(2000)]),
      );
      const started = Date.now();
      run<Result>("lead-triage", {
        context: {
          result: {
            ...leadContext(),
            lead: {
              message: "x",
              extra: fields,
              list: Array.from({ length: 100_000 }, () => "a@"),
            },
          },
        },
        triageagent: goodLead,
        validanswer: { passed: true },
      });
      expect(Date.now() - started).toBeLessThan(1000);
    });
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

  // Finding T1 (QA pass 5): the sensitive-text patterns took quadratic time on a long answer (an unanchored
  // `[A-Za-z0-9._%+-]+@`). Fixed in version 3; versions 1 and 2 keep the gap, pinned here until their source goes.
  it.fails("version 1 still takes quadratic time on a long answer", () => {
    const started = Date.now();
    ticket({ rationale: "a1".repeat(20_000) });
    expect(Date.now() - started).toBeLessThan(250);
  });
});

/** Hostile shapes, each 400,000 characters: no pattern may take more than linear time on any of them. */
const SHAPES: Record<string, string> = {
  "letters and digits, no @": "a1".repeat(200_000),
  "local-part runs and @ signs": "a.b@".repeat(100_000),
  "domains with dots": `x@${"a.".repeat(199_998)}`,
  "@ after every character": "a@".repeat(200_000),
  "keywords with no value": "pin-".repeat(100_000),
  "keywords, then a long word": `pin${"x".repeat(399_000)}`,
  "keywords and spaces": `token${" ".repeat(399_990)}`,
  "keyword, colon, spaces": `password:${" ".repeat(399_980)}`,
  "digits and separators": "1 ".repeat(200_000),
  "plus signs and digits": "+1".repeat(200_000),
  "words that look like keys": "Ab1!Ab1! ".repeat(44_000),
  sentences: "Send us the code. ".repeat(22_000),
  // Version 4's split-secret reading works line by line: shapes that make many short lines.
  "cue at the end of every line": "password is\n".repeat(33_000),
  "hyphen wraps": "pin is 48-\n9x".repeat(40_000),
  "labelled halves": "first half: ab1 ".repeat(25_000),
  "keyword, spaces, no end": "pin  ".repeat(80_000),
};
// Version 3's wall-clock budget is not asserted here: it takes 1-6 s on CI hardware, is known_blocked and runs
// nowhere. Its CI times are recorded in docs/evidence/ticket-v3/10-ci-timing.txt. Version 4 keeps the budget.
describe.each(["ticket-triage-v4"])("hostile shapes of 400,000 characters: %s", (workflow) => {
  const slow = 1000;
  it.each(Object.entries(SHAPES))(
    "policy.js on an answer of %s takes under a second",
    (_name, text) => {
      const started = Date.now();
      ticketIn(workflow, {
        rationale: text,
        suggested_reply: text,
        extracted: [{ field: "symptom", value: text, evidence: text }],
      });
      expect(Date.now() - started).toBeLessThan(slow);
    },
  );
  it.each(Object.entries(SHAPES))(
    "policy.js on a ticket of %s takes under a second",
    (_name, text) => {
      const started = Date.now();
      ticketIn(workflow, {}, undefined, {
        snapshot: { subject: text, body: text, status: "open" },
      });
      expect(Date.now() - started).toBeLessThan(slow);
    },
  );
  it.each(Object.entries(SHAPES))(
    "policy.js on a ticket and an answer of %s, both too long, sends it to a person",
    (_name, text) => {
      const started = Date.now();
      const r = ticketIn(
        workflow,
        {
          rationale: text,
          suggested_reply: text,
          extracted: [{ field: "symptom", value: text, evidence: text }],
        },
        undefined,
        { snapshot: { subject: text, body: text, status: "open" } },
      );
      expect(Date.now() - started).toBeLessThan(slow);
      expect(r.proposal).toMatchObject({
        category: "needs_review",
        suggested_reply: "",
        extracted: [],
      });
      expect(r.proposal?.rationale).toMatch(/too long to check|repeated a secret/);
    },
  );
  it.each(Object.entries(SHAPES))(
    "context.js on a ticket of %s takes under a second",
    (_name, text) => {
      const started = Date.now();
      const { ticket: shown } = run<{
        ticket: { body: string; subject: string; possibleDuplicates: string[] };
      }>(
        workflow,
        {
          start: {
            snapshot: {
              subject: text,
              body: text,
              department: text,
              possibleDuplicates: [text],
              status: "open",
            },
          },
        },
        "context.js",
      );
      expect(Date.now() - started).toBeLessThan(slow);
      expect(shown.body.length).toBeLessThanOrEqual(4_000 + 4_000);
    },
  );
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
  // Finding T2 (QA pass 5): redaction ran over the whole body before the 4,000-character cut. Fixed in version 3
  // (cut first, linear patterns); versions 1 and 2 keep the gap.
  it.fails("version 1 still redacts the body before it cuts it", () => {
    const started = Date.now();
    context("a1".repeat(20_000));
    expect(Date.now() - started).toBeLessThan(250);
  });
  it("version 3 cuts the body to 4,000 characters before it redacts it (so it may come out a little longer)", () => {
    const text = `${"a".repeat(3_970)} pat@example.com`;
    const { body } = run<{ ticket: { body: string } }>(
      "ticket-triage-v3",
      {
        start: {
          snapshot: { subject: "VPN", body: `${text} ${"b".repeat(100_000)}`, status: "open" },
        },
      },
      "context.js",
    ).ticket;
    expect(body.length).toBeLessThan(4_100); // "[email at …]" is a little longer than the address
    expect(body).not.toContain("pat@");
  });
});

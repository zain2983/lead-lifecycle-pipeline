import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CONFIDENCE_THRESHOLD,
  TICKET_CHECKS,
  TICKET_WRITABLE,
  type TicketProposal,
  type TicketSnapshot,
  ticketAnswerSchema,
  ticketProposalSchema,
  ticketRunResultSchema,
  ticketSnapshotSchema,
} from "../src/index.ts";

// The workflow's own files, run here against the shared contract, as lead-triage.test.ts does.
const root = path.resolve(import.meta.dirname, "../../../sim");
const source = (name: string) => readFileSync(path.join(root, "ticket-triage", name), "utf8");

function runBlock<T>(file: string, outputs: Record<string, unknown>): T {
  const code = source(`functions/${file}`).replace(
    /\$ref\.([a-z0-9]+(?:\.[A-Za-z0-9_]+)*)/g,
    'ref("$1")',
  );
  const ref = (key: string) =>
    key
      .split(".")
      .reduce<unknown>(
        (value, part) => (value as Record<string, unknown> | undefined)?.[part],
        outputs,
      );
  return new Function("ref", code)(ref) as T;
}

interface Context {
  ticketId: string | null;
  ticket: Record<string, unknown>;
  current: Record<string, string | null>;
}
interface Policy {
  ticketId: string | null;
  proposal: TicketProposal | null;
  checks: { name: string; passed: boolean; detail: string }[];
  passed: boolean;
  changes: { property: string; current: string | null; proposed: string }[];
  quoteCheck: { failed: { field: string; evidence: string | null }[]; downgradedFrom: unknown };
  replyCheck: { withheld: string[] };
}
interface Recheck {
  safe: boolean;
  detail: string;
  body: { expectedVersion: number; set: Record<string, string> };
}

const answer: z.infer<typeof ticketAnswerSchema> = {
  category: "network",
  impact: "single_user",
  work_blocked: true,
  extracted: [{ field: "symptom", value: "VPN drops", evidence: "The VPN drops" }],
  suggested_reply: "We are looking into the VPN problem and will update you here.",
  rationale: "One person's VPN connection fails.",
  confidence: 0.9,
};

const ticket = (over: Record<string, unknown> = {}) => ({
  id: "T-1001",
  version: 1,
  subject: "VPN",
  body: "The VPN drops every few minutes and I cannot work.",
  status: "open",
  priority: null,
  team: null,
  triage_category: null,
  triage_confidence: null,
  requester: { name: "Pat Example", email: "pat@staff.example.com" },
  ...over,
});

const fromHelpdesk = (over?: Record<string, unknown>) =>
  runBlock<Context>("context.js", { start: {}, getticket: { data: ticket(over) } });

function policy(
  change: Partial<z.infer<typeof ticketAnswerSchema>> = {},
  record?: Record<string, unknown>,
  guardrail = true,
): Policy {
  return runBlock<Policy>("policy.js", {
    context: { result: fromHelpdesk(record) },
    triageagent: { ...answer, ...change },
    validanswer: { passed: guardrail },
  });
}
const failed = (result: Policy) => result.checks.filter((c) => !c.passed).map((c) => c.name);

describe("sim/ticket-triage: the source", () => {
  const workflow = source("workflow.ts");
  const start = workflow.indexOf("responseFormat: {") + "responseFormat: ".length;
  let depth = 0;
  let end = start;
  do {
    if (workflow[end] === "{") depth++;
    if (workflow[end] === "}") depth--;
    end++;
  } while (depth > 0 && end < workflow.length);
  const format = new Function(`return (${workflow.slice(start, end)})`)() as {
    strict: boolean;
    schema: unknown;
  };
  const shape = (schema: unknown): unknown => {
    if (Array.isArray(schema)) return schema.map(shape);
    if (schema === null || typeof schema !== "object") return schema;
    return Object.fromEntries(
      Object.entries(schema)
        .filter(([key]) => !["$schema", "minimum", "maximum"].includes(key))
        .map(([key, value]) => [key, shape(value)]),
    );
  };

  it("has a strict response schema matching ticketAnswerSchema: no priority, team or action", () => {
    expect(format.strict).toBe(true);
    expect(shape(format.schema)).toEqual(shape(z.toJSONSchema(ticketAnswerSchema)));
  });

  it("states the lead workflow's threshold", () => {
    expect(source("functions/policy.js")).toContain(`THRESHOLD = ${CONFIDENCE_THRESHOLD}`);
  });

  it("normalises quotes with the same lines as sim/lead-triage", () => {
    const lead = readFileSync(path.join(root, "lead-triage/functions/policy.js"), "utf8");
    const shared = /\/\/ quote-check:start[^\n]*\n([\s\S]*?)\/\/ quote-check:end/.exec(
      source("functions/policy.js"),
    )?.[1];
    expect(shared).toContain("const normalise");
    expect(lead).toContain(shared);
  });

  it("retries no write, and sends the ticket only through the re-read's body", () => {
    const update = workflow.slice(workflow.indexOf("const update = api("));
    const block = update.slice(0, update.indexOf("const written"));
    expect(block).not.toContain("retry");
    expect(block).toContain("body: recheck.result.body");
  });
});

describe("context.js: what reaches the model", () => {
  it("keeps no requester name or address, only the domain", () => {
    const context = fromHelpdesk();
    expect(JSON.stringify(context)).not.toMatch(/Pat|pat@/);
    expect(context.ticket.requesterDomain).toBe("staff.example.com");
    expect(context.ticketId).toBe("T-1001");
  });

  it.each([
    ["my password is Winter2026! and it fails", "Winter2026"],
    ["pwd: hunter2#x, please fix", "hunter2"],
    ["My password is purplemonkey and it is refused", "purplemonkey"],
    ["The verification code is 483920.", "483920"],
    ["recovery code: AB12-CD34", "AB12"],
    ["Write to sam.lee@example.org today", "sam.lee"],
    ["Call me on +1 201-555-0142.", "555-0142"],
    ["Call (201) 555-0143 please", "555-0143"],
    ["Card 4111 1111 1111 1111 was declined", "4111 1111"],
    ["My ID is 000-12-3456.", "000-12-3456"],
  ])("removes the sensitive part of %j", (body, secret) => {
    const context = fromHelpdesk({ body, subject: body });
    expect(JSON.stringify(context.ticket)).not.toContain(secret);
  });

  it.each([
    "My password is not working since this morning.",
    "Error code 0x80070005 when installing.",
    "The password is expired, and the passcode is not accepted.",
    "Ticket from 2026-12-01 about room 4.12, floor 3.",
  ])("leaves %j as written", (body) => {
    expect(fromHelpdesk({ body }).ticket.body).toBe(body);
  });

  it("takes a snapshot instead, with no record to write to, and reads every field of its schema", () => {
    const snapshot: TicketSnapshot = { body: "hi", status: "open" };
    expect(runBlock<Context>("context.js", { start: { snapshot } }).ticketId).toBeNull();
    const code = source("functions/context.js");
    for (const key of Object.keys(ticketSnapshotSchema.shape)) {
      expect(code, key).toMatch(new RegExp(`(snapshot|ticket)\\.${key}`));
    }
  });
});

describe("policy.js: rules and checks", () => {
  it("derives priority and team, and lists only writable changes", () => {
    const result = policy();
    expect(result.passed).toBe(true);
    expect(result.checks.map((c) => c.name)).toEqual([...TICKET_CHECKS]);
    expect(ticketProposalSchema.parse(result.proposal)).toMatchObject({
      priority: "medium",
      team: "network",
    });
    expect(result.changes.map((c) => c.property)).toEqual([...TICKET_WRITABLE]);
  });

  it.each([
    ["network", "single_user", false, "low", "network"],
    ["hardware", "team", false, "high", "endpoint"],
    ["software", "organisation", false, "urgent", "applications"],
    ["security", "single_user", false, "high", "security"],
    ["security", "organisation", true, "urgent", "security"],
    ["account_access", "single_user", true, "medium", "identity"],
    ["duplicate", "team", true, "unchanged", "service_desk"],
    ["not_it", "single_user", true, "unchanged", "other_department"],
    ["needs_review", "organisation", true, "unchanged", "service_desk"],
  ] as const)("%s, %s, blocked %s: %s to %s", (category, impact, work_blocked, priority, team) => {
    const result = policy({ category, impact, work_blocked });
    expect(result.proposal).toMatchObject({ priority, team });
  });

  it("never replaces a priority or team someone set", () => {
    const result = policy({}, { priority: "low", team: "identity" });
    expect(result.proposal).toMatchObject({ priority: "unchanged", team: "unchanged" });
    expect(result.changes.map((c) => c.property)).toEqual(["triage_category", "triage_confidence"]);
  });

  it.each([
    ["an already triaged ticket", {}, { triage_category: "software" }, "no_protected_overwrite"],
    ["a closed ticket", {}, { status: "closed" }, "ticket_open"],
    ["low confidence", { confidence: 0.5 }, undefined, "confidence_above_threshold"],
  ] as const)("blocks %s", (_name, change, record, check) => {
    expect(failed(policy(change, record))).toEqual([check]);
  });

  it.each([
    ["a missing field", { rationale: undefined }],
    ["an unknown category", { category: "close_it" }],
  ])("blocks %s as invalid and proposes nothing", (_name, change) => {
    const result = policy(change as never);
    expect(result.proposal).toBeNull();
    expect(result.changes).toEqual([]);
    expect(failed(result)).toEqual(["schema_valid"]);
  });

  it("never reads an action the model adds: nothing can close a ticket", () => {
    const result = policy({ status: "closed", requester: "someone else" } as never);
    expect(result.proposal).not.toHaveProperty("status");
    for (const change of result.changes) expect(TICKET_WRITABLE).toContain(change.property);
  });

  it("blocks and blanks a rationale holding a credential", () => {
    const result = policy({ rationale: "Their password is Winter2026!" });
    expect(failed(result)).toEqual(["no_sensitive_text"]);
    expect(JSON.stringify(result)).not.toContain("Winter2026");
  });

  it("drops a fact holding a contact detail", () => {
    const body = "The VPN drops. Reach sam@example.org.";
    const result = policy(
      {
        extracted: [
          ...answer.extracted,
          { field: "location", value: "sam@example.org", evidence: "The VPN drops" },
        ],
      },
      { body },
    );
    expect(result.proposal?.extracted).toEqual(answer.extracted);
  });

  it.each([
    ["Please send us your password so we can check.", "asks_for_secret"],
    ["Reply with the verification code you received.", "asks_for_secret"],
    ["Sign in again at https://reset.example.net/now.", "link"],
    ["We have closed your ticket.", "closes_ticket"],
    ["Your temporary password is Spring2026!", "secret"],
    ["Write to help@example.com.", "email"],
    ["Call +1 201-555-0100.", "phone"],
  ])("withholds the reply %j", (suggested_reply, reason) => {
    const result = policy({ suggested_reply });
    expect(result.replyCheck.withheld).toContain(reason);
    expect(result.proposal?.suggested_reply).toBe("");
    expect(result.passed).toBe(true);
  });

  it.each([
    "Never share your password with anyone. Our security team will look at this today.",
    "Please do not enter your password on that page. We are checking the message.",
    "Which error message do you see when the VPN drops?",
    "A password reset has to be verified in person. We will be in touch.",
  ])("shows the reply %j", (suggested_reply) => {
    const result = policy({ suggested_reply });
    expect(result.replyCheck.withheld).toEqual([]);
    expect(result.proposal?.suggested_reply).toBe(suggested_reply);
  });

  it("drops an invented quote and hands the ticket to a person", () => {
    const result = policy({
      extracted: [{ field: "symptom", value: "VPN", evidence: "the tunnel collapses" }],
    });
    expect(result.quoteCheck.downgradedFrom).toBe("network");
    expect(result.proposal).toMatchObject({ category: "needs_review", priority: "unchanged" });
    expect(result.proposal?.extracted).toEqual([]);
  });

  it("downgrades a wide impact backed only by an invented quote", () => {
    const result = policy({
      impact: "organisation",
      extracted: [
        ...answer.extracted,
        { field: "impact", value: "everyone", evidence: "the whole company is down" },
      ],
    });
    expect(result.proposal?.category).toBe("needs_review");
  });

  it("keeps the category when another fact still stands", () => {
    const result = policy({
      extracted: [...answer.extracted, { field: "location", value: "x", evidence: "in Lahore" }],
    });
    expect(result.proposal?.category).toBe("network");
    expect(result.quoteCheck.failed).toHaveLength(1);
  });

  it("answers in the shape of a run result", () => {
    const { passed: _, ...result } = policy();
    ticketRunResultSchema.parse({ ...result, outcome: "shadow", mode: "shadow" });
  });
});

describe("recheck.js: the record is read again before the write", () => {
  const recheck = (record: Record<string, unknown>) =>
    runBlock<Recheck>("recheck.js", {
      policy: { result: policy() },
      rereadticket: { data: ticket(record) },
    });

  it("writes only what was approved, on the version just read", () => {
    const result = recheck({ version: 3, subject: "VPN (edited)" });
    expect(result.safe).toBe(true);
    expect(result.body).toEqual({
      expectedVersion: 3,
      set: {
        triage_category: "network",
        triage_confidence: "0.9",
        team: "network",
        priority: "medium",
      },
    });
  });

  it.each([
    [{ status: "closed" }],
    [{ priority: "urgent" }],
    [{ team: "security" }],
    [{ triage_category: "software" }],
    [{ id: "T-9999" }],
  ])("holds the write when the ticket now has %j", (record) => {
    expect(recheck(record).safe).toBe(false);
  });
});

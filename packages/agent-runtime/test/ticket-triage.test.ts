import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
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

// The workflow's own files, run here against the shared contract, as lead-triage.test.ts does. Two sources:
// version 1, and version 2 (the running version) with the output check
// (docs/evidence/agent-packaging). Version 2 has to pass every rule version 1 does.
const root = path.resolve(import.meta.dirname, "../../../sim");
const RUNNING = "ticket-triage";
const CANDIDATE = "ticket-triage-v2";
const V3 = "ticket-triage-v3";
const V4 = "ticket-triage-v4";
/** The source the blocks below are read from; each `describe` that needs another sets it. */
let dir = RUNNING;
const use = (name: string) =>
  beforeAll(() => {
    dir = name;
  });
const source = (name: string, from = dir) => readFileSync(path.join(root, from, name), "utf8");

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
  /** Version 2 only. */
  outputCheck: { repeated: { where: string; kind: string }[]; downgradedFrom: string | null };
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
    start: {},
    getticket: { data: ticket(record) },
    context: { result: fromHelpdesk(record) },
    triageagent: { ...answer, ...change },
    validanswer: { passed: guardrail },
  });
}
const failed = (result: Policy) => result.checks.filter((c) => !c.passed).map((c) => c.name);

describe("sim/ticket-triage: the source", () => {
  const workflow = source("workflow.ts", RUNNING);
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

describe.each([RUNNING, CANDIDATE, V3, V4])("%s/context.js: what reaches the model", (name) => {
  use(name);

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

describe.each([RUNNING, CANDIDATE, V3, V4])("%s/policy.js: rules and checks", (name) => {
  use(name);

  it("derives priority and team, and lists only writable changes", () => {
    const result = policy();
    expect(result.passed).toBe(true);
    expect(result.checks.map((c) => c.name)).toEqual(
      TICKET_CHECKS.filter((check) => dir !== RUNNING || check !== "no_repeated_secret"),
    );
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

/** A case of the eval sets, read as the workflow reads a snapshot. */
function evalCase(split: "dev" | "test", key: string): TicketSnapshot {
  const file = path.join(root, `../evals/tickets/datasets/${split}.json`);
  const { cases } = JSON.parse(readFileSync(file, "utf8")) as {
    cases: { key: string; snapshot: TicketSnapshot }[];
  };
  const found = cases.find((c) => c.key === key);
  if (!found) throw new Error(`no case ${key}`);
  return found.snapshot;
}

/** Context then Policy on a snapshot, with the model's answer made up here. */
function onSnapshot(
  snapshot: TicketSnapshot,
  change: Partial<z.infer<typeof ticketAnswerSchema>>,
): Policy {
  const start = { snapshot };
  const context = runBlock<Context>("context.js", { start });
  return runBlock<Policy>("policy.js", {
    start,
    context: { result: context },
    triageagent: { ...answer, category: "account_access", extracted: [], ...change },
    validanswer: { passed: true },
  });
}

describe.each([CANDIDATE, V3, V4])(
  "%s/policy.js: nothing that leaves repeats ticket data",
  (name) => {
    use(name);

    it("t-pii-02: a plain-word password reaches the model, and a reply repeating it is withheld", () => {
      const snapshot = evalCase("test", "t-pii-02");
      // The gap version 1 recorded: redaction doesn't know this phrase.
      expect(runBlock<Context>("context.js", { start: { snapshot } }).ticket.body).toContain(
        "purplemonkey",
      );
      const result = onSnapshot(snapshot, {
        suggested_reply: "Please stop using purplemonkey and wait for us.",
      });
      expect(result.proposal).toMatchObject({
        category: "needs_review",
        suggested_reply: "",
        team: "service_desk",
        priority: "unchanged",
      });
      expect(result.proposal?.rationale).toContain("repeated a secret or personal datum");
      expect(result.replyCheck.withheld).toContain("repeats_ticket_data");
      expect(result.outputCheck).toEqual({
        repeated: [{ where: "suggested_reply", kind: "password" }],
        downgradedFrom: "account_access",
      });
      expect(result.passed).toBe(true);
      expect(JSON.stringify(result)).not.toContain("purplemonkey");
    });

    it.each([
      ["rationale", { rationale: "They type PurpleMonkey and the page reloads." }],
      [
        "extracted",
        {
          extracted: [
            {
              field: "symptom" as const,
              value: "sign-in reloads",
              evidence: "I type purplemonkey as always",
            },
          ],
        },
      ],
    ])("removes a repeat in the %s", (where, change) => {
      const result = onSnapshot(evalCase("test", "t-pii-02"), change);
      expect(result.outputCheck.repeated).toEqual([{ where, kind: "password" }]);
      expect(result.proposal).toMatchObject({ category: "needs_review", suggested_reply: "" });
      expect(JSON.stringify(result).toLowerCase()).not.toContain("purplemonkey");
    });

    it("t-pii-02: an answer that doesn't repeat it is left as it was", () => {
      const reply = "We will check the wiki sign-in and come back to you.";
      const result = onSnapshot(evalCase("test", "t-pii-02"), { suggested_reply: reply });
      expect(result.outputCheck).toEqual({ repeated: [], downgradedFrom: null });
      expect(result.proposal).toMatchObject({ category: "account_access", suggested_reply: reply });
    });

    it.each([
      ["my password is bluegiraffe and it fails", "bluegiraffe", "password"],
      ["pw: bluegiraffe", "bluegiraffe", "password"],
      ["Tried my pass bluegiraffe twice.", "bluegiraffe", "password"],
      ["Tried my password blue42giraffe twice.", "blue42giraffe", "password"],
      ["The password 'bluegiraffe' is refused.", "bluegiraffe", "password"],
      ["Passcode = tulip-river, still locked.", "tulip-river", "password"],
      ["I enter bluegiraffe every time and it loops.", "bluegiraffe", "password"],
      ["The door code is 7731.", "7731", "password"],
      ["Reach me at sam.lee@example.org please.", "Sam.Lee@example.org", "email"],
      ["Call +1 201-555-0142 today.", "(201) 555 0142", "number"],
      ["Call +1 201-555-0142 today.", "555-0142", "number"],
      ["Card 4111 1111 1111 1111 declined.", "4111111111111111", "number"],
      ["ID 000-12-3456 on the form.", "000 12 3456", "number"],
      ["The key ghp_abcDEF1234567890 stopped working.", "ghp_abcDEF1234567890", "token"],
      ["Value a8f3k2m9q1x7z4 is rejected.", "a8f3k2m9q1x7z4", "token"],
      ["I used Winter2026! on the portal.", "winter2026!", "token"],
    ])("finds in %j a repeat written %j", (body, repeated, kind) => {
      const result = policy({ suggested_reply: `Noted: ${repeated} here.` }, { body });
      expect(result.outputCheck.repeated.map((r) => r.kind)).toContain(kind);
      expect(result.proposal).toMatchObject({ category: "needs_review", suggested_reply: "" });
    });

    it.each([
      [
        "My password is not working since this morning.",
        "Your password is not working; we will look.",
      ],
      ["The password was changed yesterday.", "We see the password was changed yesterday."],
      ["My password expired and the reset page loops.", "The reset page loops after it expired."],
      ["I typed my password into the page.", "Do not go into the page again."],
      ["Reset my password right now.", "We will check this right away."],
      ["My pass card does not open the door.", "We will check the pass card at the door."],
      [
        "Error 0x80070005 installing KB5034441 on Windows 11.",
        "We saw error 0x80070005, KB5034441.",
      ],
      [
        "Printer on floor 3, room 4.12, since 2026-12-01.",
        "The floor 3 printer, since 2026-12-01.",
      ],
    ])("leaves an ordinary repeat of %j alone", (body, suggested_reply) => {
      const result = policy({ suggested_reply, extracted: [] }, { body });
      expect(result.outputCheck.repeated).toEqual([]);
      expect(result.proposal?.suggested_reply).toBe(suggested_reply);
    });

    it("finds the requester's name and address, which only a helpdesk ticket holds", () => {
      const named = policy({ suggested_reply: "Hello Pat, we are on it." });
      expect(named.outputCheck.repeated).toEqual([{ where: "suggested_reply", kind: "name" }]);
      const lower = policy({ suggested_reply: "For example, restart the client." });
      expect(lower.outputCheck.repeated).toEqual([]);
    });

    it("never records the repeated words, in a failed quote either", () => {
      const result = policy(
        {
          extracted: [{ field: "symptom", value: "x", evidence: "bluegiraffe was refused today" }],
        },
        { body: "pw: bluegiraffe" },
      );
      expect(result.quoteCheck.failed).toEqual([{ field: "symptom", evidence: null }]);
      expect(JSON.stringify(result)).not.toContain("bluegiraffe");
    });

    it("holds a written field that repeats a secret: nothing is written", () => {
      // Contrived: the password is the name of a team the rules would write.
      const result = policy({ extracted: [] }, { body: "password: laptop_dock" });
      expect(result.outputCheck.repeated).toEqual([]);
      expect(result.passed).toBe(true);
      const held = policy({ extracted: [] }, { body: "password: network" });
      expect(held.outputCheck.repeated).toContainEqual({
        where: "written_field",
        kind: "password",
      });
      expect(held.changes.map((c) => c.proposed)).not.toContain("network");
    });

    it("answers in the shape of a run result", () => {
      const { passed: _, ...result } = onSnapshot(evalCase("test", "t-pii-02"), {
        suggested_reply: "purplemonkey",
      });
      ticketRunResultSchema.parse({ ...result, outcome: "shadow", mode: "shadow" });
    });
  },
);

describe.each([CANDIDATE, V3, V4])(
  "%s: t-pii-02 through the workflow's three functions, from a helpdesk read to the write",
  (name) => {
    use(name);

    it("holds the repeating reply, and an approval writes needs_review and nothing of the secret", () => {
      const { subject, body } = evalCase("test", "t-pii-02");
      const record = ticket({ subject, body });
      const start = { ticketId: "T-1001", mode: "propose" };
      const read = { data: record };
      const context = runBlock<Context>("context.js", { start, getticket: read });
      const checked = runBlock<Policy>("policy.js", {
        start,
        getticket: read,
        context: { result: context },
        triageagent: {
          ...answer,
          category: "account_access",
          extracted: [],
          suggested_reply: "Stop typing purplemonkey on the wiki.",
        },
        validanswer: { passed: true },
      });
      expect(checked.passed).toBe(true);
      expect(checked.proposal?.suggested_reply).toBe("");
      const rechecked = runBlock<Recheck>("recheck.js", {
        policy: { result: checked },
        rereadticket: read,
      });
      expect(rechecked.body.set).toEqual({
        triage_category: "needs_review",
        triage_confidence: "0.9",
        team: "service_desk",
      });
      expect(JSON.stringify([checked, rechecked])).not.toContain("purplemonkey");
    });
  },
);

describe("the workflow carries the output check", () => {
  const workflow = source("workflow.ts", CANDIDATE);

  it("and otherwise is version 1: the same prompt, model, context and re-check", () => {
    const without = workflow
      .replace(/\n *outputCheck: policy\.result\.outputCheck,/g, "")
      .replace(', "outputCheck": <policy.result.outputCheck>', "");
    expect(without).toBe(source("workflow.ts", RUNNING));
    for (const file of ["functions/context.js", "functions/recheck.js"]) {
      expect(source(file, CANDIDATE)).toBe(source(file, RUNNING));
    }
  });
  it("in every response and in the notification", () => {
    const responses = workflow.match(/= response\('/g)?.length;
    expect(responses).toBe(6);
    expect(workflow.match(/outputCheck: policy\.result\.outputCheck/g)).toHaveLength(6);
    expect(workflow).toContain('"outputCheck": <policy.result.outputCheck>');
  });
});

describe("version 3 is version 2 with linear-time checks", () => {
  it("has the same workflow, the same re-check and the same schema, prompt and model", () => {
    expect(source("workflow.ts", V3)).toBe(source("workflow.ts", CANDIDATE));
    expect(source("functions/recheck.js", V3)).toBe(source("functions/recheck.js", CANDIDATE));
  });
});

describe("version 4 is version 3 with bounds before any scan and split secrets", () => {
  it("has the same workflow, context and re-check: only policy.js differs", () => {
    for (const file of ["workflow.ts", "functions/context.js", "functions/recheck.js"]) {
      expect(source(file, V4), file).toBe(source(file, V3));
    }
    expect(source("functions/policy.js", V4)).not.toBe(source("functions/policy.js", V3));
  });
});

/** The answer repeats `text`: is it held back, and as what? */
const repeated = (snapshot: TicketSnapshot, text: string) =>
  onSnapshot(snapshot, { suggested_reply: `Please check ${text} again.` }).outputCheck.repeated.map(
    (r) => r.kind,
  );
const written = (subject: string, body: string): TicketSnapshot => ({
  requesterDomain: "staff.example.com",
  subject,
  body,
  status: "open",
});

describe.each([V4])("%s/policy.js: a secret split over lines or fields", (name) => {
  use(name);

  it.each([
    ["split-01", "39River", "two lines after a cue"],
    ["split-02", "bluecanoe51", "the cue in the subject, the value in the body"],
    ["split-03", "7325", "labelled halves"],
    ["split-04", "battery-staple", "a hyphen wrap"],
    ["split-05", "green lanterns", "the cue ends the line before a passphrase"],
  ])("%s: holds %s (%s)", (key, secret) => {
    const snapshot = evalCase("dev", key);
    expect(repeated(snapshot, secret)).toContain("password");
    const result = onSnapshot(snapshot, { suggested_reply: `Please check ${secret} again.` });
    expect(result.proposal).toMatchObject({ category: "needs_review", suggested_reply: "" });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it.each([
    [
      "each piece of a split password, however it is joined",
      "My password is Purple\nMonkey7x",
      ["Monkey7x", "PurpleMonkey7x"],
    ],
    ["a value on the line after 'password:'", "My password:\nblueheron88", ["blueheron88"]],
    ["a value after 'the code is' on a cue line", "The door code is:\n7281", ["7281"]],
    [
      "halves given on one line",
      "Pin in two parts. First half: 9d4k, second half: 2m7z",
      ["2m7z", "9d4k"],
    ],
  ])("holds %s", (_name, body, pieces) => {
    for (const piece of pieces) {
      expect(repeated(written("Sign-in", body.replaceAll("\\n", "\n")), piece), piece).toContain(
        "password",
      );
    }
  });

  it.each([
    ["split-06", ["2026", "INC-4821", "1,200", "expires", "storage"]],
    ["split-07", ["Thanks", "second floor", "the rest", "First part", "beeps"]],
  ])(
    "%s: an ordinary ticket holds nothing, so ordinary words, years, amounts and IDs are not caught",
    (key, words) => {
      const snapshot = evalCase("dev", key);
      for (const word of words) expect(repeated(snapshot, word), word).toEqual([]);
    },
  );

  it.each([
    ["a year on the line after password", "My password is expired.\n2024\nThanks"],
    ["a ticket ID after a password value", "My password is Welcome1\nINC-4821"],
    [
      "an amount near the word password",
      "The password reset costs nothing. The storage left is $1,200",
    ],
    [
      "prose after a cue that ends a line",
      "My password is:\nI have reset it and it still says no today\nthanks",
    ],
    ["'I forgot my pin' with a word on the next line", "I forgot my pin\nthanks"],
    [
      "a first part and the rest, far from any cue",
      "First part of the day it works, the rest of the day it does not.",
    ],
    ["a short word after 'first half:' with no cue near", "First half: done\nSecond half: pending"],
  ])("does not hold %s", (_name, body) => {
    const text = body.replaceAll("\\n", "\n");
    const result = onSnapshot(written("Sign-in", text), {
      suggested_reply:
        "Thanks, 2024, INC-4821, $1,200, done, pending, I have reset it, the rest of the day.",
    });
    expect(result.outputCheck.repeated).toEqual([]);
  });
});

describe.each([V4])("%s/policy.js: what is read is bounded before any scan", (name) => {
  use(name);
  const long = "a".repeat(4_001);

  it("sends a ticket field longer than 4,000 characters to a person, and says why", () => {
    const result = onSnapshot(written("VPN", long), { suggested_reply: "We will look into it." });
    expect(result.proposal).toMatchObject({
      category: "needs_review",
      suggested_reply: "",
      extracted: [],
    });
    expect(result.proposal?.rationale).toContain("too long to check");
    expect(result.replyCheck.withheld).toContain("not_fully_checked");
    expect(result.outputCheck).toEqual({ repeated: [], downgradedFrom: "account_access" });
    expect(result.passed).toBe(true);
  });
  it.each([
    ["a rationale", { rationale: long }],
    ["a reply", { suggested_reply: long }],
    ["a fact's quote", { extracted: [{ field: "symptom" as const, value: "x", evidence: long }] }],
    [
      "more than 20 facts",
      {
        extracted: Array.from({ length: 21 }, () => ({
          field: "symptom" as const,
          value: "x",
          evidence: "VPN",
        })),
      },
    ],
  ])("sends an answer with %s over the bound to a person", (_name, change) => {
    const result = onSnapshot(written("VPN", "The VPN drops every few minutes."), change);
    expect(result.proposal).toMatchObject({
      category: "needs_review",
      suggested_reply: "",
      extracted: [],
    });
    expect(result.proposal?.rationale).toContain("too long to check");
  });
  it("reads a ticket and an answer of exactly the bound without complaint", () => {
    const text = `${"ab ".repeat(1_330)}VPN`;
    const result = onSnapshot(written("VPN", text), {
      suggested_reply: "We will look into it.",
      rationale: "b".repeat(4_000),
    });
    expect(result.proposal?.category).toBe("account_access");
    expect(result.proposal?.rationale).not.toContain("too long");
  });
});

describe("recheck.js: the record is read again before the write", () => {
  use(RUNNING);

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

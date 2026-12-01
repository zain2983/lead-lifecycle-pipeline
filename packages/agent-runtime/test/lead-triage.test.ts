import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CHECK_NAMES,
  CONFIDENCE_THRESHOLD,
  quoteCheckSchema,
  type TriageAnswer,
  type TriageProposal,
  type TriageSnapshot,
  triageAnswerSchema,
  type triageChangeSchema,
  triageCheckSchema,
  triageProposalSchema,
  triageSnapshotSchema,
} from "../src/index.ts";

// The workflow's own files, run here against the shared contract. Sim runs them as the body of a function,
// with `$ref.<block>.<path>` replaced by that block's output; this does the same.
const dir = path.resolve(import.meta.dirname, "../../../sim/lead-triage");
const source = (name: string) => readFileSync(path.join(dir, name), "utf8");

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
  contactId: string | null;
  lead: Record<string, unknown>;
  current: Record<string, string | null>;
  optedOut: boolean;
  sensitive: boolean;
}
interface Policy {
  contactId: string | null;
  proposal: TriageProposal | null;
  checks: z.infer<typeof triageCheckSchema>[];
  passed: boolean;
  changes: z.infer<typeof triageChangeSchema>[];
  quoteCheck: z.infer<typeof quoteCheckSchema>;
}
interface Recheck {
  safe: boolean;
  detail: string;
  properties: Record<string, string>;
}

const proposal: TriageProposal = {
  triage_disposition: "qualified",
  hs_lead_status: "OPEN",
  lifecyclestage: "marketingqualifiedlead",
  route: "sales",
  owner: "sales_queue",
  extracted: [{ field: "intent", value: "a demo", evidence: "We want a demo" }],
  rationale: "Asked for a demo with a budget.",
  confidence: 0.9,
};

/** What the model answers; the policy adds the fields that follow by rule. */
const answered: TriageAnswer = triageAnswerSchema.strip().parse(proposal);

const contact = (properties: Record<string, string | null> = {}) => ({
  id: "101",
  properties: {
    email: "pat@buyer.example.com",
    firstname: "Pat",
    phone: "+1 201-555-0101",
    message: "We want a demo",
    lifecyclestage: "lead",
    ...properties,
  },
});

const fromHubSpot = (properties?: Record<string, string | null>) =>
  runBlock<Context>("context.js", {
    start: {},
    getcontact: { contact: contact(properties) },
  });

function policy(
  answer: Partial<TriageAnswer> = {},
  properties?: Record<string, string | null>,
  options: { snapshot?: TriageSnapshot; guardrail?: boolean } = {},
): Policy {
  const context = options.snapshot
    ? runBlock<Context>("context.js", { start: { snapshot: options.snapshot } })
    : fromHubSpot(properties);
  return runBlock<Policy>("policy.js", {
    context: { result: context },
    triageagent: { ...answered, ...answer },
    validanswer: { passed: options.guardrail ?? true },
  });
}
const failed = (result: Policy) => result.checks.filter((c) => !c.passed).map((c) => c.name);

describe("sim/lead-triage: the response schema", () => {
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

  /** The structure both sides must agree on; zod also bounds `confidence`, which the policy checks. */
  const shape = (schema: unknown): unknown => {
    if (Array.isArray(schema)) return schema.map(shape);
    if (schema === null || typeof schema !== "object") return schema;
    return Object.fromEntries(
      Object.entries(schema)
        .filter(([key]) => !["$schema", "minimum", "maximum"].includes(key))
        .map(([key, value]) => [key, shape(value)]),
    );
  };

  it("is strict and matches triageAnswerSchema", () => {
    expect(format.strict).toBe(true);
    expect(shape(format.schema)).toEqual(shape(z.toJSONSchema(triageAnswerSchema)));
  });

  it("states the same threshold as the policy", () => {
    expect(source("functions/policy.js")).toContain(`THRESHOLD = ${CONFIDENCE_THRESHOLD}`);
  });
});

describe("context.js: only allow-listed fields go further", () => {
  it("keeps no name, email address or phone number from the HubSpot record", () => {
    const context = fromHubSpot();
    const text = JSON.stringify(context);
    expect(text).not.toMatch(/Pat|pat@|555-0101/);
    expect(context.lead.emailDomain).toBe("buyer.example.com");
    expect(context.contactId).toBe("101");
    expect(context.sensitive).toBe(true);
  });

  it("takes a snapshot instead, drops unknown keys and has no record to write to", () => {
    const snapshot = { message: "hi", sensitive: false, email: "x@example.com" };
    const context = runBlock<Context>("context.js", { start: { snapshot } });
    expect(context.contactId).toBeNull();
    expect(context.sensitive).toBe(false);
    expect(JSON.stringify(context)).not.toContain("x@example.com");
  });

  it("reads every field of the snapshot schema", () => {
    const code = source("functions/context.js");
    for (const key of Object.keys(triageSnapshotSchema.shape)) {
      expect(code, key).toContain(`snapshot.${key}`);
    }
  });
});

describe("policy.js: the checks", () => {
  it("passes a good proposal and lists the forward changes", () => {
    const result = policy();
    expect(result.passed).toBe(true);
    expect(result.checks.map((c) => c.name)).toEqual([...CHECK_NAMES]);
    for (const check of result.checks) triageCheckSchema.parse(check);
    expect(result.proposal).toEqual(triageProposalSchema.parse(proposal));
    expect(result.changes).toEqual([
      { property: "triage_disposition", current: null, proposed: "qualified" },
      { property: "triage_confidence", current: null, proposed: "0.9" },
      { property: "hs_lead_status", current: null, proposed: "OPEN" },
      { property: "lifecyclestage", current: "lead", proposed: "marketingqualifiedlead" },
    ]);
  });

  it.each([
    ["a missing field", { rationale: undefined }],
    ["an unknown disposition", { triage_disposition: "hot" }],
    ["a confidence above 1", { confidence: 2 }],
    ["a bad extracted item", { extracted: [{ field: "email", value: "", evidence: "" }] }],
  ])("blocks %s as invalid and proposes nothing", (_name, answer) => {
    const result = policy(answer as unknown as Partial<TriageAnswer>);
    expect(result.passed).toBe(false);
    expect(result.proposal).toBeNull();
    expect(result.changes).toEqual([]);
    expect(failed(result)).toEqual(["schema_valid"]);
  });

  it("blocks when the guardrail failed", () => {
    expect(failed(policy({}, undefined, { guardrail: false }))).toEqual(["schema_valid"]);
  });

  it("blocks low confidence, and accepts the threshold itself", () => {
    expect(failed(policy({ confidence: 0.69 }))).toEqual(["confidence_above_threshold"]);
    expect(policy({ confidence: CONFIDENCE_THRESHOLD }).passed).toBe(true);
  });

  it("never replaces an approved disposition, even with the same value", () => {
    for (const triage_disposition of ["spam", "qualified"]) {
      expect(failed(policy({}, { triage_disposition }))).toEqual(["no_protected_overwrite"]);
    }
  });

  it("never replaces a lead status someone is working", () => {
    const worked = policy({}, { hs_lead_status: "IN_PROGRESS" });
    expect(worked.passed).toBe(true);
    expect(worked.proposal?.hs_lead_status).toBe("unchanged");
    expect(worked.changes.map((c) => c.property)).not.toContain("hs_lead_status");
    expect(policy({}, { hs_lead_status: "NEW" }).proposal?.hs_lead_status).toBe("OPEN");
  });

  it("derives route, owner and status from the disposition alone", () => {
    const spam = policy({ triage_disposition: "spam" });
    expect(spam.proposal).toMatchObject({
      hs_lead_status: "UNQUALIFIED",
      lifecyclestage: "unchanged",
      route: "discard",
      owner: "none",
    });
    // A model that still sends those fields doesn't get to choose them.
    const pushy = policy({ lifecyclestage: "customer" } as unknown as Partial<TriageAnswer>);
    expect(pushy.proposal?.lifecyclestage).toBe("marketingqualifiedlead");
  });

  it("blocks an opted-out contact", () => {
    expect(failed(policy({}, { hs_email_optout: "true" }))).toEqual(["not_opted_out"]);
  });

  it("proposes no backward lifecycle move, and none from a stage it can't rank", () => {
    for (const lifecyclestage of ["customer", "opportunity", "other"]) {
      const result = policy({}, { lifecyclestage });
      expect(result.passed).toBe(true);
      expect(result.proposal?.lifecyclestage).toBe("unchanged");
      expect(result.changes.map((c) => c.property)).not.toContain("lifecyclestage");
    }
  });

  it("moves a stage only for a qualified lead, and never to the stage it is in", () => {
    const properties = (result: Policy) => result.changes.map((c) => c.property);
    expect(properties(policy({ triage_disposition: "nurture" }))).not.toContain("lifecyclestage");
    expect(properties(policy({}, { lifecyclestage: "marketingqualifiedlead" }))).not.toContain(
      "lifecyclestage",
    );
  });

  it("blocks health words in the rationale unless the lead is known not to be sensitive", () => {
    const rationale = "Asked about addiction treatment.";
    expect(failed(policy({ rationale }))).toEqual(["no_health_words"]);
    const open = policy({ rationale }, undefined, {
      snapshot: { sensitive: false, lifecycleStage: "lead" },
    });
    expect(open.passed).toBe(true);
  });

  it("drops a fact that quotes a health word on a sensitive lead", () => {
    const extracted = [
      { field: "intent" as const, value: "x", evidence: "my medication" },
      { field: "timeline" as const, value: "today", evidence: "today" },
    ];
    const message = "Call me today about my medication";
    const result = policy({ extracted }, { message });
    expect(result.passed).toBe(true);
    expect(result.proposal?.extracted).toEqual([extracted[1]]);
    // Dropped for its words, not because the quote failed.
    expect(result.quoteCheck).toEqual({ failed: [], downgradedFrom: null });
    const open = policy({ extracted }, undefined, { snapshot: { message, sensitive: false } });
    expect(open.proposal?.extracted).toEqual(extracted);
  });
});

describe("policy.js: every quote is looked up in the input", () => {
  type Fact = TriageAnswer["extracted"][number];
  const fact = (field: Fact["field"], evidence: string): Fact => ({ field, value: "x", evidence });
  const lead = (message: string, rest: TriageSnapshot = {}) => ({
    snapshot: { message, sensitive: false, lifecycleStage: "lead", ...rest },
  });
  const check = (
    extracted: Fact[],
    options: { snapshot: TriageSnapshot },
    answer: Partial<TriageAnswer> = {},
  ) => policy({ ...answer, extracted }, undefined, options);

  it.each([
    ["other capitals", "WE WANT A DEMO", "We want a demo"],
    ["other spacing", "We  want\na demo", "We want a demo"],
    ["curly for straight quote marks", "the team’s “pro” plan", `The team's "pro" plan`],
    ["quote marks and a full stop around it", '"We want a demo."', "We want a demo, please"],
    ["composed for decomposed accents", "une de\u0301mo", "Nous voulons une d\u00e9mo"],
  ])("finds a quote with %s", (_name, evidence, message) => {
    const result = check([fact("intent", evidence)], lead(message));
    expect(result.quoteCheck.failed).toEqual([]);
    expect(result.proposal?.extracted).toHaveLength(1);
    expect(result.proposal?.triage_disposition).toBe("qualified");
  });

  it("looks in every text field the model was shown, the company record included", () => {
    const options = lead("We want a demo", {
      jobTitle: "Controller",
      company: { name: "Indus Ledger Works", employees: "120" },
      serviceArea: ["Lahore"],
    });
    const facts = [
      fact("job_title", "Controller"),
      fact("company_name", "Indus Ledger Works"),
      fact("company_size", "120"),
      fact("location", "Lahore"),
    ];
    expect(check(facts, options).quoteCheck.failed).toEqual([]);
  });

  it.each([
    ["an invented quote", "budget is approved"],
    ["a respelled quote", "We want a demonstration"],
    ["two other fields joined", "Controller, Karachi"],
    ["a place written backwards", "Pakistan, Karachi"],
    ["a place with a country the lead does not have", "Karachi, India"],
    ["a fragment of the input's JSON", '"city":"Karachi"'],
    ["a value from the record, not the lead", "marketingqualifiedlead"],
    ["an empty quote", ""],
    ["quote marks alone", '"..."'],
  ])("drops the fact behind %s and records it", (_name, evidence) => {
    const options = lead("We want a demo", {
      city: "Karachi",
      country: "Pakistan",
      lifecycleStage: "marketingqualifiedlead",
    });
    const kept = fact("intent", "We want a demo");
    const result = check([kept, fact("location", evidence)], options);
    expect(result.proposal?.extracted).toEqual([kept]);
    expect(result.quoteCheck).toEqual({
      failed: [{ field: "location", evidence }],
      downgradedFrom: null,
    });
    // The request itself is quoted, so the label stands.
    expect(result.proposal?.triage_disposition).toBe("qualified");
    expect(quoteCheckSchema.parse(result.quoteCheck)).toEqual(result.quoteCheck);
  });

  const place = { city: "Karachi", country: "Pakistan" };

  it.each([
    ["with a comma and a space", "Karachi, Pakistan"],
    ["with a comma alone", "Karachi,Pakistan"],
    ["with the field names", "city: Karachi, country: Pakistan"],
    ["as the input's JSON writes them", 'Karachi","country":"Pakistan'],
    ["with other capitals and a full stop", "KARACHI, PAKISTAN."],
  ])("finds a city and country joined %s", (_name, evidence) => {
    const result = check([fact("location", evidence)], lead("hello", place), {
      triage_disposition: "spam",
    });
    expect(result.quoteCheck).toEqual({ failed: [], downgradedFrom: null });
    expect(result.proposal?.triage_disposition).toBe("spam");
    expect(result.proposal?.extracted).toHaveLength(1);
  });

  it("joins a company's own city and country, and never one record's city with the other's country", () => {
    const options = lead("hello", { ...place, company: { city: "Madrid", country: "Spain" } });
    expect(check([fact("location", "Madrid, Spain")], options).quoteCheck.failed).toEqual([]);
    for (const mixed of ["Karachi, Spain", "Madrid, Pakistan"]) {
      expect(check([fact("location", mixed)], options).quoteCheck.failed).toHaveLength(1);
    }
  });

  it("joins nothing when the city or the country is missing", () => {
    const options = lead("hello", { city: "Karachi", country: null });
    for (const evidence of ["Karachi, null", "Karachi,", "city: Karachi, country: "]) {
      const failed = check([fact("location", evidence)], options).quoteCheck.failed;
      expect(failed).toHaveLength(1);
    }
  });

  it("sends a label with no quote left to a person, and proposes no status or stage", () => {
    for (const triage_disposition of ["qualified", "spam", "nurture", "duplicate"] as const) {
      const result = check([fact("intent", "send a quote")], lead("hello"), {
        triage_disposition,
      });
      expect(result.quoteCheck.downgradedFrom).toBe(triage_disposition);
      expect(result.proposal).toMatchObject({
        triage_disposition: "needs_review",
        hs_lead_status: "unchanged",
        lifecyclestage: "unchanged",
        route: "manual_review",
        owner: "operations_queue",
        extracted: [],
      });
      expect(result.proposal?.rationale).toMatch(/^A quote behind the label is not in the input/);
      expect(result.passed).toBe(true);
      expect(result.changes.map((c) => c.property)).toEqual([
        "triage_disposition",
        "triage_confidence",
      ]);
      triageProposalSchema.parse(result.proposal);
    }
  });

  it("does not let a qualified label rest on a request nobody made", () => {
    const facts = [fact("job_title", "Controller"), fact("intent", "wants a demo")];
    const options = lead("hello", { jobTitle: "Controller" });
    const result = check(facts, options);
    expect(result.quoteCheck.downgradedFrom).toBe("qualified");
    expect(result.proposal?.triage_disposition).toBe("needs_review");
    expect(result.proposal?.extracted).toEqual([facts[0]]);
    // Other labels rest on more than a request, so one real quote keeps them.
    const nurture = check(facts, options, { triage_disposition: "nurture" });
    expect(nurture.proposal?.triage_disposition).toBe("nurture");
    // A second, real intent quote keeps `qualified`.
    const real = check([...facts, fact("intent", "hello")], options);
    expect(real.proposal?.triage_disposition).toBe("qualified");
  });

  it("changes nothing when the model offered no facts, or already asked for review", () => {
    const none = check([], lead("hello"), { triage_disposition: "spam" });
    expect(none.proposal?.triage_disposition).toBe("spam");
    expect(none.quoteCheck).toEqual({ failed: [], downgradedFrom: null });
    const review = check([fact("intent", "invented")], lead("hello"), {
      triage_disposition: "needs_review",
      rationale: "Too thin.",
    });
    expect(review.quoteCheck.downgradedFrom).toBeNull();
    expect(review.proposal?.rationale).toBe("Too thin.");
  });

  it("keeps the other checks: low confidence and a health word still block", () => {
    const invented = [fact("intent", "invented")];
    expect(failed(check(invented, lead("hello"), { confidence: 0.5 }))).toEqual([
      "confidence_above_threshold",
    ]);
    const sick = check(invented, lead("hello", { sensitive: true }), {
      rationale: "Asked about addiction treatment.",
    });
    expect(failed(sick)).toEqual(["no_health_words"]);
  });

  it("records a failed health quote on a sensitive lead without its words", () => {
    const invented = [fact("intent", "I need rehab")];
    const sensitive = check(invented, lead("hello", { sensitive: true }));
    expect(sensitive.quoteCheck.failed).toEqual([{ field: "intent", evidence: null }]);
    expect(sensitive.proposal?.triage_disposition).toBe("needs_review");
    expect(JSON.stringify(sensitive)).not.toContain("rehab");
    const open = check(invented, lead("hello"));
    expect(open.quoteCheck.failed).toEqual([{ field: "intent", evidence: "I need rehab" }]);
  });

  it("reports an empty check for an invalid answer", () => {
    expect(policy({ confidence: 2 }).quoteCheck).toEqual({ failed: [], downgradedFrom: null });
  });
});

describe("recheck.js: the record is read again after the approval", () => {
  const approved = policy();
  const recheck = (properties: Record<string, string | null>, id = "101") =>
    runBlock<Recheck>("recheck.js", {
      policy: { result: approved },
      rereadcontact: { contact: { id, properties } },
    });

  it("writes exactly the approved changes when nothing moved", () => {
    const result = recheck({ lifecyclestage: "lead" });
    expect(result.safe).toBe(true);
    expect(result.properties).toEqual({
      triage_disposition: "qualified",
      triage_confidence: "0.9",
      hs_lead_status: "OPEN",
      lifecyclestage: "marketingqualifiedlead",
    });
  });

  it.each([
    ["a sales stage was reached", { lifecyclestage: "opportunity" }],
    ["someone set a disposition", { lifecyclestage: "lead", triage_disposition: "spam" }],
    ["someone started working it", { lifecyclestage: "lead", hs_lead_status: "IN_PROGRESS" }],
    ["the contact opted out", { lifecyclestage: "lead", hs_email_optout: "true" }],
  ])("writes nothing when %s while it waited", (_name, properties) => {
    expect(recheck(properties).safe).toBe(false);
  });

  it("writes nothing to another record", () => {
    expect(recheck({ lifecyclestage: "lead" }, "999").safe).toBe(false);
  });
});

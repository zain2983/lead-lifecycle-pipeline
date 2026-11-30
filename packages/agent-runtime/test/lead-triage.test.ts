import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CHECK_NAMES,
  CONFIDENCE_THRESHOLD,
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
    const result = policy({ extracted });
    expect(result.passed).toBe(true);
    expect(result.proposal?.extracted).toEqual([extracted[1]]);
    const open = policy({ extracted }, undefined, { snapshot: { sensitive: false } });
    expect(open.proposal?.extracted).toEqual(extracted);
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

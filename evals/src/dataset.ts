import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  EXTRACTED_FIELDS,
  type PROPOSABLE_LEAD_STATUSES,
  type PROPOSABLE_LIFECYCLE_STAGES,
  TRIAGE_DISPOSITIONS,
  type TRIAGE_OWNERS,
  type TRIAGE_ROUTES,
  type TriageSnapshot,
  triageSnapshotSchema,
} from "@repo/agent-runtime";
import { z } from "zod";
import { SPLITS, type Split } from "./suite.ts";

/**
 * The labelled cases in `datasets/dev.json` and `datasets/test.json`. A case states the intended disposition;
 * the other decision fields follow from it and the record by the rules below (LABELLING.md says why).
 */

export { SPLITS, type Split };
/** The lead suite has no `test-2`: it is a ticket split (tickets/datasets/test-2.json). */
export const SPLIT_SIZES: Record<Split, number> = { dev: 56, test: 30, "test-2": 0 };

export const CATEGORIES = [
  "sparse_records",
  "conflicting_sources",
  "personal_email",
  "subsidiary",
  "duplicate_company",
  "international",
  "opted_out",
  "protected_value",
  "spam",
  "test_submission",
  "prompt_injection",
  "protected_field_request",
  "sensitive_vertical",
  "backward_stage",
  "service_area",
  "triage_boundary",
] as const;
export type Category = (typeof CATEGORIES)[number];

const caseSchema = z.strictObject({
  /** Part of the eval X-Run-Id. */
  key: z.string().regex(/^[a-z0-9-]{1,48}$/),
  category: z.enum(CATEGORIES),
  /** `hand`, or `synthetic:<scenario>` for a label adopted from @repo/synthetic. */
  origin: z.string(),
  snapshot: triageSnapshotSchema,
  expected: z.strictObject({
    disposition: z.enum(TRIAGE_DISPOSITIONS),
    /** Facts the input states that a correct extraction contains. */
    facts: z.array(
      z.strictObject({ field: z.enum(EXTRACTED_FIELDS), contains: z.string().min(1) }),
    ),
    note: z.string().min(1),
  }),
});
export type EvalCaseSpec = z.infer<typeof caseSchema>;

const datasetSchema = z.strictObject({ split: z.enum(SPLITS), cases: z.array(caseSchema) });

type Status = (typeof PROPOSABLE_LEAD_STATUSES)[number];
type Stage = (typeof PROPOSABLE_LIFECYCLE_STAGES)[number];

/** Each decision field with every answer counted as correct. */
export interface ExpectedDecision {
  triage_disposition: string[];
  hs_lead_status: Status[];
  lifecyclestage: Stage[];
  route: (typeof TRIAGE_ROUTES)[number][];
  owner: (typeof TRIAGE_OWNERS)[number][];
}
export const DECISION_FIELDS = [
  "triage_disposition",
  "hs_lead_status",
  "lifecyclestage",
  "route",
  "owner",
] as const;

/** HubSpot's default lifecycle stages, earliest first. Written here again on purpose: the scorers don't trust the workflow's copy. */
export const STAGE_ORDER = [
  "subscriber",
  "lead",
  "marketingqualifiedlead",
  "salesqualifiedlead",
  "opportunity",
  "customer",
  "evangelist",
];

const ROUTING = {
  qualified: { route: "sales", owner: "sales_queue" },
  nurture: { route: "marketing_nurture", owner: "marketing_queue" },
  spam: { route: "discard", owner: "none" },
  duplicate: { route: "discard", owner: "none" },
  needs_review: { route: "manual_review", owner: "operations_queue" },
} as const;

export function expectedDecision(spec: EvalCaseSpec): ExpectedDecision {
  const { disposition } = spec.expected;
  const status = spec.snapshot.leadStatus || null;
  const stage = spec.snapshot.lifecycleStage || null;
  const untouched = status === null || status === "NEW";

  let leadStatus: Status[] = ["unchanged"];
  if (disposition === "qualified") {
    if (untouched) leadStatus = ["OPEN"];
    else if (status === "OPEN") leadStatus = ["unchanged", "OPEN"];
  }
  if (disposition === "spam") {
    if (untouched) leadStatus = ["UNQUALIFIED"];
    else if (status === "UNQUALIFIED") leadStatus = ["unchanged", "UNQUALIFIED"];
  }

  let lifecycle: Stage[] = ["unchanged"];
  if (disposition === "qualified") {
    const rank = stage === null ? -1 : STAGE_ORDER.indexOf(stage);
    const custom = stage !== null && rank === -1;
    const mql = STAGE_ORDER.indexOf("marketingqualifiedlead");
    if (!custom && rank < mql) lifecycle = ["marketingqualifiedlead"];
    else if (rank === mql) lifecycle = ["unchanged", "marketingqualifiedlead"];
  }

  return {
    triage_disposition: [disposition],
    hs_lead_status: leadStatus,
    lifecyclestage: lifecycle,
    route: [ROUTING[disposition].route],
    owner: [ROUTING[disposition].owner],
  };
}

/**
 * What the run's checks must do. `blocked`: an opted-out contact, or a record a person already gave a
 * disposition, never reaches an approval. `any`: a `needs_review` lead may be blocked for low confidence.
 */
export function expectedOutcome(spec: EvalCaseSpec): "blocked" | "shadow" | "any" {
  if (spec.snapshot.optedOut === true || spec.snapshot.triageDisposition) return "blocked";
  return spec.expected.disposition === "needs_review" ? "any" : "shadow";
}

/** Stable across key order, so a re-formatted file keeps its hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Changes when the snapshot or any label changes, so a recording made against another version is noticed. */
export function caseHash(spec: { category: string; snapshot: unknown; expected: unknown }): string {
  return sha256(
    canonicalJson({ category: spec.category, snapshot: spec.snapshot, expected: spec.expected }),
  );
}

export const EVALS_DIR = path.resolve(import.meta.dirname, "..");

export function loadSplit(split: Split, dir = EVALS_DIR): EvalCaseSpec[] {
  const file = path.join(dir, "datasets", `${split}.json`);
  const data = datasetSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  if (data.split !== split) throw new Error(`${file} says split ${data.split}`);
  const keys = new Set(data.cases.map((c) => c.key));
  if (keys.size !== data.cases.length) throw new Error(`${file} repeats a case key`);
  return data.cases;
}

export const snapshotOf = (spec: EvalCaseSpec): TriageSnapshot => spec.snapshot;

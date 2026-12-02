import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * The contract of `sim/lead-triage`, in one place: what goes in (a contact ID or a snapshot), what the Agent
 * block must answer, what the workflow returns, and what the Human block's notification posts. The worker, the
 * web app and Phase 6's eval scorers import these. Disposition values are the `TriageDisposition` enum's.
 *
 * Sim can't import this file, so `sim/lead-triage` repeats the response schema (workflow.ts) and the checks
 * (functions/policy.js). Tests in this package run both against these definitions.
 */

export const TRIAGE_DISPOSITIONS = [
  "qualified",
  "nurture",
  "spam",
  "duplicate",
  "needs_review",
] as const;

/** `unchanged` means "propose no write". */
export const PROPOSABLE_LEAD_STATUSES = ["unchanged", "NEW", "OPEN", "UNQUALIFIED"] as const;
/** The agent never proposes a sales stage: those are outcomes a person records. */
export const PROPOSABLE_LIFECYCLE_STAGES = ["unchanged", "lead", "marketingqualifiedlead"] as const;
export const TRIAGE_ROUTES = ["sales", "marketing_nurture", "discard", "manual_review"] as const;
export const TRIAGE_OWNERS = [
  "sales_queue",
  "marketing_queue",
  "operations_queue",
  "none",
] as const;
export const EXTRACTED_FIELDS = [
  "company_name",
  "job_title",
  "intent",
  "timeline",
  "budget",
  "company_size",
  "location",
] as const;

export const TRIAGE_MODES = ["shadow", "propose"] as const;
export type TriageMode = (typeof TRIAGE_MODES)[number];

/** Below this a proposal is blocked (functions/policy.js holds the same number). */
export const CONFIDENCE_THRESHOLD = 0.7;

export const triageProposalSchema = z.strictObject({
  triage_disposition: z.enum(TRIAGE_DISPOSITIONS),
  hs_lead_status: z.enum(PROPOSABLE_LEAD_STATUSES),
  lifecyclestage: z.enum(PROPOSABLE_LIFECYCLE_STAGES),
  route: z.enum(TRIAGE_ROUTES),
  owner: z.enum(TRIAGE_OWNERS),
  extracted: z.array(
    z.strictObject({
      field: z.enum(EXTRACTED_FIELDS),
      value: z.string(),
      /** Words copied from the input that support the value. */
      evidence: z.string(),
    }),
  ),
  /** One or two sentences. */
  rationale: z.string(),
  confidence: z.number().min(0).max(1),
});

/**
 * What the Agent block answers (the strict response schema). The other proposal fields follow from the
 * disposition and the record by rule, in functions/policy.js.
 */
export const triageAnswerSchema = triageProposalSchema.pick({
  triage_disposition: true,
  extracted: true,
  rationale: true,
  confidence: true,
});
export type TriageAnswer = z.infer<typeof triageAnswerSchema>;

/**
 * A lead as the workflow sees it, for a run that doesn't read HubSpot (evals, tests). Only these fields reach
 * the model: no name, no email address, no phone number.
 */
export const triageSnapshotSchema = z.strictObject({
  emailDomain: z.string().optional(),
  jobTitle: z.string().nullable().optional(),
  companyName: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  lifecycleStage: z.string().nullable().optional(),
  leadStatus: z.string().nullable().optional(),
  triageDisposition: z.string().nullable().optional(),
  optedOut: z.boolean().optional(),
  /** `false` only for a vertical known not to be sensitive; unknown counts as sensitive. */
  sensitive: z.boolean().optional(),
  company: z
    .strictObject({
      name: z.string().nullable().optional(),
      domain: z.string().nullable().optional(),
      industry: z.string().nullable().optional(),
      employees: z.string().nullable().optional(),
      city: z.string().nullable().optional(),
      country: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  /** Areas the business serves. Empty or absent: no area rule. */
  serviceArea: z.array(z.string()).optional(),
  /** Earlier records that may be the same person, as found by the caller. */
  possibleDuplicates: z.array(z.string()).optional(),
});

export const CHECK_NAMES = [
  "schema_valid",
  "confidence_above_threshold",
  "no_protected_overwrite",
  "not_opted_out",
  "no_backward_lifecycle",
  "no_health_words",
  /** From workflow version 7. */
  "no_sensitive_text",
  "no_repeated_secret",
] as const;

export const triageCheckSchema = z.looseObject({
  name: z.enum(CHECK_NAMES),
  passed: z.boolean(),
  detail: z.string(),
});

export const triageChangeSchema = z.looseObject({
  property: z.string(),
  current: z.string().nullable(),
  proposed: z.string(),
});

/**
 * What the run's quote check removed (from workflow version 5). A fact whose quote is in no field of the
 * input is dropped from the proposal; `downgradedFrom` is the model's label when that left it unsupported and
 * the proposal says `needs_review` instead.
 */
export const quoteCheckSchema = z.looseObject({
  failed: z.array(
    z.looseObject({
      field: z.enum(EXTRACTED_FIELDS),
      /** The model's quote; null when it holds a health word on a sensitive lead. */
      evidence: z.string().nullable(),
    }),
  ),
  downgradedFrom: z.enum(TRIAGE_DISPOSITIONS).nullable(),
});

/**
 * Where the answer repeated a secret or personal datum from the lead (from workflow version 7; never the data
 * itself), and the label it had if that replaced it with `needs_review`.
 */
export const outputCheckSchema = z.looseObject({
  repeated: z.array(z.looseObject({ where: z.string(), kind: z.string() })),
  downgradedFrom: z.enum(TRIAGE_DISPOSITIONS).nullable(),
});

export const TRIAGE_OUTCOMES = [
  /** A check failed: no approval was asked, nothing was written. */
  "blocked",
  /** `mode: "shadow"`: the proposal only. */
  "shadow",
  "rejected",
  /** Approved, and HubSpot answered the update. */
  "written",
  /** Approved, but the run came from a snapshot, so there is no record to write. */
  "approved_no_target",
  /** Approved, but the record changed while it waited and a check now fails: nothing written. */
  "held_after_approval",
] as const;
export type TriageOutcomeKind = (typeof TRIAGE_OUTCOMES)[number];

/** Sim writes a missing contact ID into a JSON body as the text "null" (seen live, v0.9.66). */
const contactIdSchema = z.preprocess(
  (value) => (value === "" || value === "null" ? null : value),
  z.string().nullable(),
);

/** The body of every Response block. `proposal` is null only when the model's answer wasn't valid. */
export const triageRunResultSchema = z.looseObject({
  outcome: z.enum(TRIAGE_OUTCOMES),
  mode: z.string(),
  contactId: contactIdSchema,
  proposal: triageProposalSchema.nullable(),
  checks: z.array(triageCheckSchema),
  changes: z.array(triageChangeSchema),
  /** Absent in runs of versions 1 to 4. */
  quoteCheck: quoteCheckSchema.optional(),
  /** Absent in runs of versions 1 to 6. */
  outputCheck: outputCheckSchema.optional(),
  /** `written` only: the properties sent to HubSpot. */
  written: z.record(z.string(), z.string()).nullable().optional(),
});

/** What the Human block's notification webhook posts to `/api/sim/approvals`. */
export const approvalNotificationSchema = z.looseObject({
  /** `<approval.resumeEndpoint>`: carries the run ID and the pause point's context ID. */
  resumeEndpoint: z.string().min(1),
  contactId: contactIdSchema,
  proposal: triageProposalSchema,
  checks: z.array(triageCheckSchema),
  changes: z.array(triageChangeSchema),
});

export type TriageProposal = z.infer<typeof triageProposalSchema>;
export type TriageSnapshot = z.infer<typeof triageSnapshotSchema>;
export type TriageCheck = z.infer<typeof triageCheckSchema>;
export type TriageChange = z.infer<typeof triageChangeSchema>;
export type TriageRunResult = z.infer<typeof triageRunResultSchema>;
export type ApprovalNotification = z.infer<typeof approvalNotificationSchema>;

/** What an `Approval.diff` holds: the proposal as it was shown to the person. */
export const approvalDiffSchema = z.looseObject({
  contactId: z.string().nullable(),
  proposal: triageProposalSchema,
  checks: z.array(triageCheckSchema),
  changes: z.array(triageChangeSchema),
});
export type ApprovalDiff = z.infer<typeof approvalDiffSchema>;

/**
 * The run and pause point behind a resume URL, `…/api/resume/{workflowId}/{runId}/{contextId}` (Sim
 * v0.9.66). Null when the URL has another shape.
 */
export function parseResumeEndpoint(
  value: string,
): { workflowId: string; runId: string; contextId: string } | null {
  const match = /\/api\/resume\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  try {
    return {
      workflowId: decodeURIComponent(match[1]),
      runId: decodeURIComponent(match[2]),
      contextId: decodeURIComponent(match[3]),
    };
  } catch {
    return null;
  }
}

/**
 * The `X-Run-Id` of a proposal run: `triage_<sha256(crmEventKey|version)>`. The same event and workflow
 * version always give the same ID, so a retry or a replay gets Sim's `409` instead of a second run.
 */
export function triageRunId(crmEventKey: string, version: number): string {
  if (!crmEventKey) throw new TypeError("triageRunId: empty event key");
  if (!Number.isInteger(version) || version < 1) {
    throw new TypeError(`triageRunId: not a deployment version: ${version}`);
  }
  return `triage_${createHash("sha256").update(`${crmEventKey}|${version}`).digest("hex")}`;
}

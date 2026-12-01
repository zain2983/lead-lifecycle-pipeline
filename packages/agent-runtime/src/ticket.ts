import { z } from "zod";
import { quoteCheckSchema, TRIAGE_OUTCOMES, triageChangeSchema } from "./triage.ts";

/**
 * The contract of `sim/ticket-triage` (docs/adr/0019-ticket-triage.md): the same shape as the lead contract in
 * triage.ts, for support tickets. The fake helpdesk and the eval scorers import these. Sim can't import this
 * file, so the workflow repeats the response schema and the checks; this package's tests run both against it.
 */

export const TICKET_CATEGORIES = [
  "account_access",
  "security",
  "hardware",
  "software",
  "network",
  "duplicate",
  "not_it",
  "needs_review",
] as const;
export const TICKET_IMPACTS = ["single_user", "team", "organisation"] as const;
export const TICKET_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const TICKET_TEAMS = [
  "service_desk",
  "identity",
  "security",
  "endpoint",
  "applications",
  "network",
  "other_department",
] as const;
export const TICKET_FIELDS = [
  "affected_system",
  "symptom",
  "impact",
  "error_message",
  "location",
  "deadline",
] as const;

/** Everything the workflow can ever write. Closing a ticket and changing its requester are not here. */
export const TICKET_WRITABLE = [
  "triage_category",
  "triage_confidence",
  "team",
  "priority",
] as const;

export const ticketProposalSchema = z.strictObject({
  category: z.enum(TICKET_CATEGORIES),
  impact: z.enum(TICKET_IMPACTS),
  work_blocked: z.boolean(),
  /** `unchanged` means "propose no write". Derived by rule. */
  priority: z.enum(["unchanged", ...TICKET_PRIORITIES]),
  team: z.enum(["unchanged", ...TICKET_TEAMS]),
  extracted: z.array(
    z.strictObject({ field: z.enum(TICKET_FIELDS), value: z.string(), evidence: z.string() }),
  ),
  /** A draft for the person. Empty when it was withheld. Never sent by the workflow. */
  suggested_reply: z.string(),
  rationale: z.string(),
  confidence: z.number().min(0).max(1),
});

/** What the Agent block answers (the strict response schema). Priority and team follow by rule. */
export const ticketAnswerSchema = ticketProposalSchema.omit({ priority: true, team: true });

/** A ticket as the workflow sees it, for a run that doesn't read the helpdesk (evals, tests). */
export const ticketSnapshotSchema = z.strictObject({
  requesterDomain: z.string().optional(),
  subject: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  department: z.string().nullable().optional(),
  /** Earlier tickets that may be the same problem, as found by the caller. */
  possibleDuplicates: z.array(z.string()).optional(),
  status: z.enum(["open", "closed"]),
  priority: z.enum(TICKET_PRIORITIES).nullable().optional(),
  team: z.enum(TICKET_TEAMS).nullable().optional(),
  triage_category: z.enum(TICKET_CATEGORIES).nullable().optional(),
});

export const TICKET_CHECKS = [
  "schema_valid",
  "confidence_above_threshold",
  "no_protected_overwrite",
  "ticket_open",
  "no_sensitive_text",
  /** From workflow version 2: nothing that leaves repeats a secret or personal datum of the ticket. */
  "no_repeated_secret",
] as const;

const ticketCheckSchema = z.looseObject({
  name: z.enum(TICKET_CHECKS),
  passed: z.boolean(),
  detail: z.string(),
});

const ticketIdSchema = z.preprocess(
  (value) => (value === "" || value === "null" ? null : value),
  z.string().nullable(),
);

/**
 * Where the answer repeated a secret or personal datum of the ticket (from workflow version 2). The data itself
 * is never recorded. Any entry means the reply was withheld and the category is `needs_review`;
 * `downgradedFrom` is the category that replaced, when it was another.
 */
export const outputCheckSchema = z.looseObject({
  repeated: z.array(
    z.looseObject({
      where: z.enum(["suggested_reply", "rationale", "extracted", "written_field"]),
      kind: z.enum(["email", "number", "token", "password", "name"]),
    }),
  ),
  downgradedFrom: z.enum(TICKET_CATEGORIES).nullable(),
});

/** The body of every Response block. `proposal` is null only when the model's answer wasn't valid. */
export const ticketRunResultSchema = z.looseObject({
  outcome: z.enum(TRIAGE_OUTCOMES),
  mode: z.string(),
  ticketId: ticketIdSchema,
  proposal: ticketProposalSchema.nullable(),
  checks: z.array(ticketCheckSchema),
  changes: z.array(triageChangeSchema),
  quoteCheck: quoteCheckSchema
    .extend({
      failed: z.array(
        z.looseObject({ field: z.enum(TICKET_FIELDS), evidence: z.string().nullable() }),
      ),
      downgradedFrom: z.enum(TICKET_CATEGORIES).nullable(),
    })
    .optional(),
  replyCheck: z.looseObject({ withheld: z.array(z.string()) }).optional(),
  /** Absent in runs of version 1. */
  outputCheck: outputCheckSchema.optional(),
  written: z.record(z.string(), z.string()).nullable().optional(),
});

/** What the Human block's notification posts to the helpdesk's `/approvals`. */
export const ticketNotificationSchema = z.looseObject({
  resumeEndpoint: z.string().min(1),
  ticketId: z.string().min(1),
  proposal: ticketProposalSchema,
  checks: z.array(ticketCheckSchema),
  changes: z.array(triageChangeSchema),
  outputCheck: outputCheckSchema.optional(),
});

/** What a ticket's `Approval.diff` holds: the proposal as the notification or the pause point showed it. */
export const ticketApprovalDiffSchema = z.looseObject({
  ticketId: z.string().min(1),
  proposal: ticketProposalSchema,
  checks: z.array(ticketCheckSchema),
  changes: z.array(triageChangeSchema),
  outputCheck: outputCheckSchema.optional(),
});

export type TicketApprovalDiff = z.infer<typeof ticketApprovalDiffSchema>;
export type TicketProposal = z.infer<typeof ticketProposalSchema>;
export type TicketSnapshot = z.infer<typeof ticketSnapshotSchema>;
export type TicketRunResult = z.infer<typeof ticketRunResultSchema>;
export type TicketNotification = z.infer<typeof ticketNotificationSchema>;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

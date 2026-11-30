/**
 * What a lead's disposition means for conversions already recorded (PLAN Phase 12.1). Configuration, with a
 * version: every correction batch stores the version that made it, and any change here is a new one.
 *
 * It fails closed: only spam or test **with evidence**, once confirmed, retracts; only a confirmed partial
 * refund with a new total restates. Everything else leaves the platforms alone.
 */
export const DISPOSITION_RULE_VERSION = "disposition-1";

export const DISPOSITIONS = [
  "spam",
  "test",
  "duplicate",
  "auto_disqualified",
  "no_show",
  "partial_refund",
  "unknown",
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export type CorrectionAction = "retract" | "restate" | "investigate" | "hold" | "keep";

/** A person's say, or an agent's proposal that a person approved (counted for spam and test only). */
export type ConfirmationKind = "person" | "agent_proposal_and_approval";

export const DISPOSITION_MAP: Readonly<
  Record<
    Disposition,
    {
      action: CorrectionAction;
      confirmedBy: readonly ConfirmationKind[];
      needsEvidence: boolean;
      why: string;
    }
  >
> = {
  spam: {
    action: "retract",
    confirmedBy: ["person", "agent_proposal_and_approval"],
    needsEvidence: true,
    why: "spam with evidence, confirmed",
  },
  test: {
    action: "retract",
    confirmedBy: ["person", "agent_proposal_and_approval"],
    needsEvidence: true,
    why: "a test submission with evidence, confirmed",
  },
  duplicate: {
    action: "investigate",
    confirmedBy: [],
    needsEvidence: false,
    why: "a duplicate is investigated first: which record is real isn't known",
  },
  auto_disqualified: {
    action: "hold",
    confirmedBy: [],
    needsEvidence: false,
    why: "a score isn't a retraction command; hold until it is mapped",
  },
  no_show: {
    action: "keep",
    confirmedBy: [],
    needsEvidence: false,
    why: "what was recorded happened; a missed meeting retracts nothing",
  },
  partial_refund: {
    action: "restate",
    confirmedBy: ["person"],
    needsEvidence: true,
    why: "a partial refund restates the total",
  },
  unknown: {
    action: "hold",
    confirmedBy: [],
    needsEvidence: false,
    why: "no rule for this disposition",
  },
};

export interface DispositionDecision {
  disposition: Disposition;
  action: CorrectionAction;
  reason: string;
  ruleVersion: string;
}

export function decideDisposition(input: {
  disposition: string;
  hasEvidence: boolean;
  confirmation: ConfirmationKind | null;
}): DispositionDecision {
  const disposition: Disposition = (DISPOSITIONS as readonly string[]).includes(input.disposition)
    ? (input.disposition as Disposition)
    : "unknown";
  const rule = DISPOSITION_MAP[disposition];
  const decided = (action: CorrectionAction, reason: string) => ({
    disposition,
    action,
    reason,
    ruleVersion: DISPOSITION_RULE_VERSION,
  });
  if (rule.action !== "retract" && rule.action !== "restate") return decided(rule.action, rule.why);
  if (rule.needsEvidence && !input.hasEvidence) return decided("hold", "no evidence attached");
  if (!input.confirmation || !rule.confirmedBy.includes(input.confirmation)) {
    return decided("hold", "not confirmed");
  }
  return decided(rule.action, rule.why);
}

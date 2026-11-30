import type { ConversionActionName, SiteVertical } from "@repo/core";

/**
 * HubSpot stage and disposition changes → conversion action, tier and who recorded it
 * (docs/signal-design.md, sections 2 and 6). The mapping depends on the site's vertical: the same change
 * means a different action on a different site.
 *
 * It fails closed:
 * - **primary = a sales outcome a person recorded**: `changeSource` is a UI or mobile source (`person`), or
 *   `INTEGRATION` with a `sourceId` on that portal's sales-simulator list (`simulated_sales`). Anything
 *   else, including a missing `sourceId` or an empty list, makes no primary event;
 * - **the agent never sets a primary action**: `triage_disposition` is secondary at most;
 * - a `triage_disposition` written through the API counts only with a recorded approval, or when the
 *   contact is marked as simulated triage.
 */
export const PERSON_CHANGE_SOURCES = [
  "CRM_UI",
  "CRM_UI_BULK_ACTION",
  "MOBILE_IOS",
  "MOBILE_ANDROID",
] as const;

/** HubSpot's default deal pipeline's won stage. "Meeting showed" is custom, with a per-account ID. */
export const CLOSED_WON_STAGE = "closedwon";

/** The contact property (and its one value) that marks a label set by `--simulate-triage`. */
export const TRIAGE_SOURCE_PROPERTY = "triage_source";
export const SIMULATED_TRIAGE = "simulated_triage";

export type ConversionRecorderName =
  | "person"
  | "agent_approved"
  | "simulated_sales"
  | "simulated_triage";

export type MappingOutcome =
  | {
      type: "conversion";
      action: ConversionActionName;
      tier: "primary" | "secondary";
      recordedBy: ConversionRecorderName;
    }
  | { type: "correction_candidate"; reason: "spam" | "duplicate" }
  | { type: "none"; reason: string };

export interface CrmChange {
  objectType: "contact" | "deal";
  propertyName: string;
  propertyValue: string;
  changeSource?: string | null;
  sourceId?: string | null;
}

export interface MappingContext {
  vertical: SiteVertical;
  /** `sourceId`s of the sales simulator's own service key in this portal. */
  salesSimulatorSourceIds: readonly string[];
  /** This portal's "Meeting showed" deal stage ID, once someone has created the stage. */
  showedStageId?: string | null;
  /** An approval with decision `approved` is recorded for this lead. */
  approvalRecorded?: boolean;
  /** The contact's `triage_source` is `simulated_triage`. */
  simulatedTriage?: boolean;
}

type Stage = "mql" | "sql" | "showed" | "won";

const ACTIONS: Record<"rehab" | "default", Record<Stage, ConversionActionName>> = {
  default: { mql: "mql", sql: "sql_accepted", showed: "showed", won: "closed_won" },
  rehab: { mql: "qualified_call", sql: "verified", showed: "showed", won: "admit" },
};

const none = (reason: string): MappingOutcome => ({ type: "none", reason });

/** Who made a change, if it was a person or the sales simulator standing in for one. */
export function salesRecorder(
  change: Pick<CrmChange, "changeSource" | "sourceId">,
  salesSimulatorSourceIds: readonly string[],
): "person" | "simulated_sales" | null {
  if ((PERSON_CHANGE_SOURCES as readonly string[]).includes(change.changeSource ?? "")) {
    return "person";
  }
  return change.changeSource === "INTEGRATION" &&
    change.sourceId &&
    salesSimulatorSourceIds.includes(change.sourceId)
    ? "simulated_sales"
    : null;
}

function stageOf(change: CrmChange, context: MappingContext): Stage | null {
  const { objectType, propertyName, propertyValue } = change;
  if (objectType === "contact" && propertyName === "lifecyclestage") {
    if (propertyValue === "marketingqualifiedlead") return "mql";
    if (propertyValue === "salesqualifiedlead") return "sql";
  }
  if (objectType === "deal" && propertyName === "dealstage") {
    if (propertyValue === CLOSED_WON_STAGE) return "won";
    if (context.showedStageId && propertyValue === context.showedStageId) return "showed";
  }
  return null;
}

/** What one property change means for conversions. */
export function mapCrmChange(change: CrmChange, context: MappingContext): MappingOutcome {
  const actions = ACTIONS[context.vertical === "rehab" ? "rehab" : "default"];
  if (change.objectType === "contact" && change.propertyName === "triage_disposition") {
    const value = change.propertyValue;
    if (value === "spam" || value === "duplicate") {
      return { type: "correction_candidate", reason: value };
    }
    if (value !== "qualified") return none(`disposition ${value || "(empty)"} is not a conversion`);
    const person =
      salesRecorder(change, []) === "person"
        ? ("person" as const)
        : context.approvalRecorded
          ? ("agent_approved" as const)
          : context.simulatedTriage
            ? ("simulated_triage" as const)
            : null;
    if (!person) {
      return none("qualified was set through the API with no recorded approval");
    }
    return { type: "conversion", action: actions.mql, tier: "secondary", recordedBy: person };
  }

  const stage = stageOf(change, context);
  if (!stage) return none("no rule for this change");
  const recordedBy = salesRecorder(change, context.salesSimulatorSourceIds);
  if (!recordedBy) {
    return none(
      `a sales outcome needs a person's change (changeSource ${change.changeSource ?? "missing"}, ` +
        `sourceId ${change.sourceId ? "not listed" : "missing"})`,
    );
  }
  return {
    type: "conversion",
    action: actions[stage],
    tier: stage === "mql" ? "secondary" : "primary",
    recordedBy,
  };
}

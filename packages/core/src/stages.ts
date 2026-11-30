import { CONVERSION_ACTIONS, type ConversionActionName } from "./events.ts";
import type { SiteVertical } from "./signals.ts";

/**
 * How far a sales process has got, in no CRM's vocabulary (docs/signal-design.md, section 2). Each CRM
 * adapter turns its own field changes into one of these; the action and tier follow here, for all of them.
 */
export type SalesStage = "mql" | "sql" | "showed" | "won";

const ACTIONS: Record<"rehab" | "default", Record<SalesStage, ConversionActionName>> = {
  default: { mql: "mql", sql: "sql_accepted", showed: "showed", won: "closed_won" },
  rehab: { mql: "qualified_call", sql: "verified", showed: "showed", won: "admit" },
};

/** The conversion a stage means on a site of this vertical, once someone allowed to has recorded it. */
export function stageConversion(
  vertical: SiteVertical,
  stage: SalesStage,
): { action: ConversionActionName; tier: "primary" | "secondary"; repeatable: boolean } {
  const action = ACTIONS[vertical === "rehab" ? "rehab" : "default"][stage];
  return {
    action,
    tier: stage === "mql" ? "secondary" : "primary",
    repeatable: CONVERSION_ACTIONS[action].repeatable,
  };
}

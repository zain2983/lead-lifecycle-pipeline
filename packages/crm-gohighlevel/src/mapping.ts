import {
  type ConversionActionName,
  type SalesStage,
  type SiteVertical,
  stageConversion,
} from "@repo/core";
import { ID_PATTERN, isOpportunityEvent } from "./events.ts";

/**
 * An opportunity's stage or status change → conversion action, tier and who recorded it
 * (docs/adr/0018-gohighlevel.md, decisions 4 to 6). The counterpart of `mapCrmChange` for HubSpot.
 *
 * HighLevel's webhooks name no author and no change source, so "who" can't be read from a change. It fails
 * closed on what can be known:
 * - a change this project registered as **its own write** is ignored;
 * - a conversion needs a **listed pipeline**: one the owner declares only people change, or one the sales
 *   simulator works. That is a statement about the pipeline, not evidence about the change;
 * - a field counts only on the event that says it changed.
 *
 * Any change to a rule or a default here is a new version.
 */
export const GOHIGHLEVEL_MAPPING_VERSION = "ghl-stage-1";

/** https://marketplace.gohighlevel.com/docs/ghl/opportunities/update-opportunity-status */
export const WON_STATUS = "won";

export interface GoHighLevelConfig {
  /** Sub-accounts whose events are taken. At least one. */
  locationIds: readonly string[];
  /** Where set, a body naming another app is dropped. */
  appId: string | null;
  salesPipelineIds: readonly string[];
  simulatedSalesPipelineIds: readonly string[];
  mqlStageIds: readonly string[];
  sqlStageIds: readonly string[];
  showedStageIds: readonly string[];
  /** Besides status `won`. */
  wonStageIds: readonly string[];
}

export interface GoHighLevelConfigInput {
  locationIds?: string;
  appId?: string;
  salesPipelineIds?: string;
  simulatedSalesPipelineIds?: string;
  mqlStageIds?: string;
  sqlStageIds?: string;
  showedStageIds?: string;
  wonStageIds?: string;
}

function list(name: string, raw: string | undefined): string[] {
  const values = [
    ...new Set(
      (raw ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  if (!values.every((value) => ID_PATTERN.test(value))) {
    throw new Error(`GoHighLevel ${name}: not a list of IDs`);
  }
  return values;
}

/** Comma-separated settings → config. Throws on anything that would make the rules ambiguous. */
export function gohighlevelConfig(input: GoHighLevelConfigInput): GoHighLevelConfig {
  const config: GoHighLevelConfig = {
    locationIds: list("location IDs", input.locationIds),
    appId: input.appId?.trim() || null,
    salesPipelineIds: list("sales pipeline IDs", input.salesPipelineIds),
    simulatedSalesPipelineIds: list("simulator pipeline IDs", input.simulatedSalesPipelineIds),
    mqlStageIds: list("mql stage IDs", input.mqlStageIds),
    sqlStageIds: list("sql stage IDs", input.sqlStageIds),
    showedStageIds: list("showed stage IDs", input.showedStageIds),
    wonStageIds: list("won stage IDs", input.wonStageIds),
  };
  if (config.locationIds.length === 0)
    throw new Error("GoHighLevel needs at least one location ID");
  if (config.salesPipelineIds.some((id) => config.simulatedSalesPipelineIds.includes(id))) {
    throw new Error("a GoHighLevel pipeline is in both the sales and the simulator list");
  }
  const stages = [
    ...config.mqlStageIds,
    ...config.sqlStageIds,
    ...config.showedStageIds,
    ...config.wonStageIds,
  ];
  if (new Set(stages).size !== stages.length) {
    throw new Error("a GoHighLevel stage can't mean two things");
  }
  return config;
}

/** What the mapping reads of one stored event. */
export interface GoHighLevelChange {
  eventType: string;
  pipelineId: string | null;
  pipelineStageId: string | null;
  status: string | null;
}

/** Which fields this event says changed. */
export function judgedFields(eventType: string): { stage: boolean; status: boolean } {
  return {
    stage: eventType === "OpportunityCreate" || eventType === "OpportunityStageUpdate",
    status: eventType === "OpportunityCreate" || eventType === "OpportunityStatusUpdate",
  };
}

/** The stage this change moved the opportunity to, if it did. Says nothing about who may record it. */
export function gohighlevelStage(
  change: GoHighLevelChange,
  config: GoHighLevelConfig,
): SalesStage | null {
  if (!isOpportunityEvent(change.eventType)) return null;
  const judged = judgedFields(change.eventType);
  if (judged.status && change.status === WON_STATUS) return "won";
  const stage = judged.stage ? change.pipelineStageId : null;
  if (!stage) return null;
  const rules = [
    ["mql", config.mqlStageIds],
    ["sql", config.sqlStageIds],
    ["showed", config.showedStageIds],
    ["won", config.wonStageIds],
  ] as const;
  return rules.find(([, ids]) => ids.includes(stage))?.[0] ?? null;
}

/** Who a change in this pipeline is declared to come from. */
export function gohighlevelRecorder(
  pipelineId: string | null,
  config: GoHighLevelConfig,
): "person" | "simulated_sales" | null {
  if (!pipelineId) return null;
  if (config.simulatedSalesPipelineIds.includes(pipelineId)) return "simulated_sales";
  return config.salesPipelineIds.includes(pipelineId) ? "person" : null;
}

export type GoHighLevelMappingOutcome =
  | {
      type: "conversion";
      action: ConversionActionName;
      tier: "primary" | "secondary";
      repeatable: boolean;
      recordedBy: "person" | "simulated_sales";
    }
  | {
      type: "none";
      reason: "own_change" | "field_missing" | "no_stage_change" | "not_a_sales_pipeline";
    };

export function mapGoHighLevelChange(
  change: GoHighLevelChange,
  context: { vertical: SiteVertical; config: GoHighLevelConfig; ownWrite: boolean },
): GoHighLevelMappingOutcome {
  const { config, vertical } = context;
  const none = (reason: Extract<GoHighLevelMappingOutcome, { type: "none" }>["reason"]) =>
    ({ type: "none", reason }) as const;
  if (context.ownWrite) return none("own_change");
  if (!isOpportunityEvent(change.eventType)) return none("no_stage_change");
  const judged = judgedFields(change.eventType);
  const stage = gohighlevelStage(change, config);
  if (!stage) {
    // Without the changed field there is no telling; a read would show only the value now.
    const missing = (judged.stage && !change.pipelineStageId) || (judged.status && !change.status);
    return none(missing ? "field_missing" : "no_stage_change");
  }
  if (!change.pipelineId) return none("field_missing");
  const recordedBy = gohighlevelRecorder(change.pipelineId, config);
  if (!recordedBy) return none("not_a_sales_pipeline");
  return { type: "conversion", ...stageConversion(vertical, stage), recordedBy };
}

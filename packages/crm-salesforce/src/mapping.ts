import {
  type ConversionActionName,
  type SalesStage,
  type SiteVertical,
  stageConversion,
} from "@repo/core";
import type { RecordFields } from "./events.ts";

/**
 * A Lead status or Opportunity stage change → conversion action, tier and who recorded it
 * (docs/adr/0014-salesforce-cdc.md, decisions 4 and 5). The counterpart of `mapCrmChange` for HubSpot.
 *
 * It fails closed:
 * - **our own writes** (a listed integration user, or our client name in `changeOrigin`) are ignored;
 * - a conversion needs a **listed** user: a sales user changing it from a first-party client or a path that
 *   sends no `changeOrigin`, or the sales simulator's user;
 * - a field counts only when this change set it: on `CREATE`, or on `UPDATE` with it in `changedFields`.
 *
 * Any change to a rule or a default here is a new version.
 */
export const SALESFORCE_MAPPING_VERSION = "sf-stage-1";

/**
 * Picklist values differ between orgs. UNVERIFIED against a live org: `Closed - Converted` is the value in
 * the documentation's lead conversion example, `Closed Won` the standard opportunity stage.
 */
export const DEFAULT_CONVERTED_LEAD_STATUS = "Closed - Converted";
export const DEFAULT_WON_STAGE = "Closed Won";
/** The `changeOrigin` client in the documentation's examples. UNVERIFIED as what Lightning sends. */
export const DEFAULT_PERSON_CLIENT = "SfdcInternalAPI";

export interface SalesforceConfig {
  orgId: string;
  /** Users this project's own writes are made as. At least one. */
  integrationUserIds: readonly string[];
  /** `changeOrigin` client names of this project's own API calls. */
  ownClientNames: readonly string[];
  salesUserIds: readonly string[];
  simulatedSalesUserIds: readonly string[];
  personClientNames: readonly string[];
  mqlLeadStatuses: readonly string[];
  sqlLeadStatuses: readonly string[];
  showedStageNames: readonly string[];
  wonStageNames: readonly string[];
}

export interface SalesforceConfigInput {
  orgId: string;
  integrationUserIds?: string;
  ownClientNames?: string;
  salesUserIds?: string;
  simulatedSalesUserIds?: string;
  personClientNames?: string;
  mqlLeadStatuses?: string;
  sqlLeadStatuses?: string;
  showedStageNames?: string;
  wonStageNames?: string;
}

const list = (raw: string | undefined, fallback: string[] = []) => {
  const values = (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return values.length > 0 ? values : fallback;
};

/** CDC sends 18-character IDs; a 15-character one in a list would silently never match. */
const ID_18 = /^[a-zA-Z0-9]{18}$/;

/** Comma-separated settings → config. Throws on anything that would make the rules unsafe. */
export function salesforceConfig(input: SalesforceConfigInput): SalesforceConfig {
  const config: SalesforceConfig = {
    orgId: input.orgId.trim(),
    integrationUserIds: list(input.integrationUserIds),
    ownClientNames: list(input.ownClientNames),
    salesUserIds: list(input.salesUserIds),
    simulatedSalesUserIds: list(input.simulatedSalesUserIds),
    personClientNames: list(input.personClientNames, [DEFAULT_PERSON_CLIENT]),
    mqlLeadStatuses: list(input.mqlLeadStatuses),
    sqlLeadStatuses: list(input.sqlLeadStatuses, [DEFAULT_CONVERTED_LEAD_STATUS]),
    showedStageNames: list(input.showedStageNames),
    wonStageNames: list(input.wonStageNames, [DEFAULT_WON_STAGE]),
  };
  if (!ID_18.test(config.orgId)) throw new Error("Salesforce org ID must be 18 characters");
  if (config.integrationUserIds.length === 0) {
    throw new Error(
      "Salesforce needs at least one integration user ID: without it our own writes count",
    );
  }
  const users = [
    ...new Set(config.integrationUserIds),
    ...new Set(config.salesUserIds),
    ...new Set(config.simulatedSalesUserIds),
  ];
  if (!users.every((id) => ID_18.test(id))) {
    throw new Error("Salesforce user IDs must be 18 characters");
  }
  if (new Set(users).size !== users.length) {
    throw new Error(
      "a Salesforce user ID is in two of the integration, sales and sales simulator lists",
    );
  }
  const overlaps = (a: readonly string[], b: readonly string[]) => a.some((v) => b.includes(v));
  if (overlaps(config.mqlLeadStatuses, config.sqlLeadStatuses)) {
    throw new Error("a lead status can't mean both mql and sql");
  }
  if (overlaps(config.showedStageNames, config.wonStageNames)) {
    throw new Error("an opportunity stage can't mean both showed and won");
  }
  return config;
}

/** What the mapping reads of one stored change. */
export interface SalesforceChange {
  entityName: string;
  changeType: string;
  changedFields: readonly string[];
  fields: RecordFields;
  commitUser: string | null;
  changeOrigin: string | null;
}

/** The `client=` part of `com/salesforce/api/<api>/<version>;client=<id>`, without a trailing slash. */
export function changeOriginClient(changeOrigin: string | null): string | null {
  const client = /;client=([^;]*)/.exec(changeOrigin ?? "")?.[1]?.replace(/\/+$/, "");
  return client || null;
}

/** The stage this change moved the record to, if it did. Says nothing about who may record it. */
export function salesforceStage(
  change: Pick<SalesforceChange, "entityName" | "changeType" | "changedFields" | "fields">,
  config: SalesforceConfig,
): SalesStage | null {
  const rules =
    change.entityName === "Lead"
      ? ({
          field: "Status",
          stages: [
            ["mql", config.mqlLeadStatuses],
            ["sql", config.sqlLeadStatuses],
          ],
        } as const)
      : change.entityName === "Opportunity"
        ? ({
            field: "StageName",
            stages: [
              ["showed", config.showedStageNames],
              ["won", config.wonStageNames],
            ],
          } as const)
        : null;
  if (!rules) return null;
  const set =
    change.changeType === "CREATE" ||
    (change.changeType === "UPDATE" && change.changedFields.includes(rules.field));
  const value = set ? change.fields[rules.field] : undefined;
  if (!value) return null;
  return rules.stages.find(([, values]) => values.includes(value))?.[0] ?? null;
}

export function isOwnChange(
  change: Pick<SalesforceChange, "commitUser" | "changeOrigin">,
  config: SalesforceConfig,
): boolean {
  const client = changeOriginClient(change.changeOrigin);
  return (
    (change.commitUser !== null && config.integrationUserIds.includes(change.commitUser)) ||
    (client !== null && config.ownClientNames.includes(client))
  );
}

/** Who made a change, if it was a sales user or the sales simulator standing in for one. */
export function salesforceRecorder(
  change: Pick<SalesforceChange, "commitUser" | "changeOrigin">,
  config: SalesforceConfig,
): "person" | "simulated_sales" | null {
  const { commitUser, changeOrigin } = change;
  if (!commitUser || isOwnChange(change, config)) return null;
  if (config.simulatedSalesUserIds.includes(commitUser)) return "simulated_sales";
  if (!config.salesUserIds.includes(commitUser)) return null;
  if (changeOrigin === null) return "person";
  // An origin we can't read a first-party client from is some API app, whoever it signed in as.
  const client = changeOriginClient(changeOrigin);
  return client !== null && config.personClientNames.includes(client) ? "person" : null;
}

export type SalesforceMappingOutcome =
  | {
      type: "conversion";
      action: ConversionActionName;
      tier: "primary" | "secondary";
      repeatable: boolean;
      recordedBy: "person" | "simulated_sales";
    }
  | { type: "none"; reason: "own_change" | "no_stage_change" | "not_a_sales_user" };

export function mapSalesforceChange(
  change: SalesforceChange,
  context: { vertical: SiteVertical; config: SalesforceConfig },
): SalesforceMappingOutcome {
  const { config, vertical } = context;
  if (isOwnChange(change, config)) return { type: "none", reason: "own_change" };
  const stage = salesforceStage(change, config);
  if (!stage) return { type: "none", reason: "no_stage_change" };
  const recordedBy = salesforceRecorder(change, config);
  if (!recordedBy) return { type: "none", reason: "not_a_sales_user" };
  return { type: "conversion", ...stageConversion(vertical, stage), recordedBy };
}

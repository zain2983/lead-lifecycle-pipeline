import type { Env } from "@repo/core";
import {
  createGoHighLevelReader,
  createGoHighLevelTokens,
  gohighlevelConfig,
  prismaGoHighLevelTokenStore,
} from "@repo/crm-gohighlevel";
import { salesforceConfig } from "@repo/crm-salesforce";
import type { PrismaClient } from "@repo/db";
import { createDataManagerClient, refreshTokenSource } from "@repo/dest-google-datamanager";
import { createMetaClient } from "@repo/dest-meta-capi";
import { createMicrosoftAdsClient, microsoftTokenSource } from "@repo/dest-microsoft-ads";
import { createTikTokClient } from "@repo/dest-tiktok-events";
import type {
  GoHighLevelDelivery,
  GoogleDelivery,
  MetaDelivery,
  MicrosoftDelivery,
  PortalMapping,
  SalesforceDelivery,
  TikTokDelivery,
} from "./deps.ts";

/** `portalId:value,…` → portal → values. Throws on anything else. */
export function parsePortalPairs(name: string, raw: string | undefined): Map<string, string[]> {
  const pairs = new Map<string, string[]>();
  for (const part of (raw ?? "").split(",")) {
    const text = part.trim();
    if (!text) continue;
    const match = /^([1-9]\d*):([\w-]+)$/.exec(text);
    if (!match) throw new Error(`${name}: expected portalId:value pairs, got "${text}"`);
    const [, portal = "", value = ""] = match;
    pairs.set(portal, [...(pairs.get(portal) ?? []), value]);
  }
  return pairs;
}

/**
 * The per-portal mapping settings. Refuses to start if a sales-simulator `sourceId` is also one used for
 * syncing or seeding: that key's writes would then count as a person's sales outcome.
 */
export function portalMappingFromEnv(
  env: Env<"conversionMapping">,
): (portalId: bigint) => PortalMapping {
  const simulator = parsePortalPairs(
    "HUBSPOT_SALES_SIM_SOURCE_IDS",
    env.HUBSPOT_SALES_SIM_SOURCE_IDS,
  );
  const integration = parsePortalPairs(
    "HUBSPOT_INTEGRATION_SOURCE_IDS",
    env.HUBSPOT_INTEGRATION_SOURCE_IDS,
  );
  const stages = parsePortalPairs("HUBSPOT_SHOWED_STAGE_IDS", env.HUBSPOT_SHOWED_STAGE_IDS);
  for (const [portal, ids] of simulator) {
    const shared = ids.filter((id) => integration.get(portal)?.includes(id));
    if (shared.length > 0) {
      throw new Error(
        `portal ${portal}: sourceId ${shared.join(", ")} is listed both as the sales simulator's and ` +
          "as a sync or seed key. The simulator needs its own service key (docs/signal-design.md).",
      );
    }
  }
  return (portalId) => ({
    salesSimulatorSourceIds: simulator.get(portalId.toString()) ?? [],
    showedStageId: stages.get(portalId.toString())?.[0] ?? null,
  });
}

/** Null when any credential is missing: the destination isn't configured. */
export function metaFromEnv(env: Env<"metaCapi">): MetaDelivery | undefined {
  const { META_DATASET_ID: datasetId, META_CAPI_TOKEN: accessToken } = env;
  const testEventCode = env.META_TEST_EVENT_CODE;
  if (!datasetId || !accessToken || !testEventCode) return undefined;
  return {
    client: createMetaClient({
      datasetId,
      accessToken,
      testEventCode,
      baseUrl: env.META_GRAPH_BASE_URL,
    }),
  };
}

export function googleFromEnv(env: Env<"googleDataManager">): GoogleDelivery | undefined {
  const {
    GADS_MANAGER_ID: loginAccountId,
    GADS_CLIENT_ID: operatingAccountId,
    GADS_CONVERSION_ACTION_IDS: actions,
    GOOGLE_OAUTH_CLIENT_ID: clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    GOOGLE_OAUTH_REFRESH_TOKEN: refreshToken,
  } = env;
  if (!loginAccountId || !operatingAccountId || !actions) return undefined;
  if (!clientId || !clientSecret || !refreshToken) return undefined;
  const conversionActionIds = new Map<string, string>();
  for (const part of actions.split(",")) {
    const match = /^\s*(\w+):(\d+)\s*$/.exec(part);
    if (!match) throw new Error("GADS_CONVERSION_ACTION_IDS: expected name:id pairs");
    conversionActionIds.set(match[1] as string, match[2] as string);
  }
  return {
    loginAccountId,
    operatingAccountId,
    conversionActionIds,
    client: createDataManagerClient({
      baseUrl: env.GADS_API_BASE_URL,
      tokens: refreshTokenSource({
        clientId,
        clientSecret,
        refreshToken,
        tokenUrl: env.GOOGLE_OAUTH_TOKEN_URL,
      }),
    }),
  };
}

export function microsoftFromEnv(env: Env<"microsoftAds">): MicrosoftDelivery | undefined {
  const {
    MSADS_CUSTOMER_ID: customerId,
    MSADS_ACCOUNT_ID: customerAccountId,
    MSADS_DEVELOPER_TOKEN: developerToken,
    MSADS_CLIENT_ID: clientId,
    MSADS_CLIENT_SECRET: clientSecret,
    MSADS_REFRESH_TOKEN: refreshToken,
  } = env;
  if (!customerId || !customerAccountId || !developerToken) return undefined;
  if (!clientId || !clientSecret || !refreshToken) return undefined;
  return {
    customerAccountId,
    client: createMicrosoftAdsClient({
      customerId,
      customerAccountId,
      developerToken,
      baseUrl: env.MSADS_API_BASE_URL,
      tokens: microsoftTokenSource({
        clientId,
        clientSecret,
        refreshToken,
        tokenUrl: env.MSADS_TOKEN_URL,
      }),
    }),
  };
}

export function tiktokFromEnv(env: Env<"tiktokEvents">): TikTokDelivery | undefined {
  const { TIKTOK_PIXEL_CODE: pixelCode, TIKTOK_ACCESS_TOKEN: accessToken } = env;
  const testEventCode = env.TIKTOK_TEST_EVENT_CODE;
  if (!pixelCode || !accessToken || !testEventCode) return undefined;
  return {
    client: createTikTokClient({
      pixelCode,
      accessToken,
      testEventCode,
      baseUrl: env.TIKTOK_API_BASE_URL,
    }),
  };
}

/**
 * Undefined without an org ID. Throws on settings that would let our own writes, or nobody's, count (see
 * `salesforceConfig`). No record reader: there is no live Salesforce client.
 */
export function salesforceFromEnv(env: Env<"salesforceMapping">): SalesforceDelivery | undefined {
  if (!env.SALESFORCE_ORG_ID) return undefined;
  return {
    config: salesforceConfig({
      orgId: env.SALESFORCE_ORG_ID,
      integrationUserIds: env.SALESFORCE_INTEGRATION_USER_IDS,
      ownClientNames: env.SALESFORCE_CLIENT_NAMES,
      salesUserIds: env.SALESFORCE_SALES_USER_IDS,
      simulatedSalesUserIds: env.SALESFORCE_SALES_SIM_USER_IDS,
      personClientNames: env.SALESFORCE_PERSON_CLIENT_NAMES,
      mqlLeadStatuses: env.SALESFORCE_MQL_LEAD_STATUSES,
      sqlLeadStatuses: env.SALESFORCE_SQL_LEAD_STATUSES,
      showedStageNames: env.SALESFORCE_SHOWED_STAGES,
      wonStageNames: env.SALESFORCE_WON_STAGES,
    }),
  };
}

/** What the record reads need besides the app's credentials: the stored install and its key. */
export interface GoHighLevelInstall {
  prisma: PrismaClient;
  /** TOKEN_ENCRYPTION_KEY, decoded. */
  encryptionKey: Uint8Array;
  log?: (event: Record<string, unknown>) => void;
}

/**
 * Undefined without a location ID. Throws on ambiguous settings (see `gohighlevelConfig`). The reader needs
 * the app's client ID and secret and the stored install; without them nothing is read back.
 */
export function gohighlevelFromEnv(
  env: Env<"gohighlevelMapping"> & Partial<Env<"gohighlevelOAuth">>,
  install?: GoHighLevelInstall,
): GoHighLevelDelivery | undefined {
  if (!env.GHL_LOCATION_IDS) return undefined;
  const config = gohighlevelConfig({
    locationIds: env.GHL_LOCATION_IDS,
    salesPipelineIds: env.GHL_SALES_PIPELINE_IDS,
    simulatedSalesPipelineIds: env.GHL_SIM_PIPELINE_IDS,
    mqlStageIds: env.GHL_MQL_STAGE_IDS,
    sqlStageIds: env.GHL_SQL_STAGE_IDS,
    showedStageIds: env.GHL_SHOWED_STAGE_IDS,
    wonStageIds: env.GHL_WON_STAGE_IDS,
  });
  const { GHL_CLIENT_ID: clientId, GHL_CLIENT_SECRET: clientSecret } = env;
  if (!install || !clientId || !clientSecret) return { config };
  const tokens = createGoHighLevelTokens({
    clientId,
    clientSecret,
    tokenUrl: env.GHL_TOKEN_URL,
    encryptionKey: install.encryptionKey,
    store: prismaGoHighLevelTokenStore(install.prisma),
    log: install.log,
  });
  return { config, reader: createGoHighLevelReader({ tokens, baseUrl: env.GHL_API_BASE_URL }) };
}

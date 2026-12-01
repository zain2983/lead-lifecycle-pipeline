import { randomBytes } from "node:crypto";
import { assertLocalDatabase } from "@repo/queue";
import { SHOWED_STAGE_ID, SIMULATOR_SOURCE_ID } from "../scenario/world.ts";
import type { Platform } from "./contracts.ts";
import { MOCK_GOOGLE_REFRESH_TOKEN, MOCK_META_DATASET, MOCK_META_TOKEN } from "./mock-platforms.ts";

/** The synthetic HubSpot portal every load-test lead belongs to. */
export const LOAD_PORTAL_ID = 900_000_000_001n;

export const ACTION_NAMES = [
  "lead",
  "mql",
  "sql_accepted",
  "showed",
  "closed_won",
  "stage_1",
  "stage_2",
  "stage_3",
  "stage_4",
  "stage_5",
] as const;

/**
 * The environment of every process of a load run, built from nothing: the two local database URLs, mock
 * credentials and the mock servers' addresses. No real credential from `.env` is passed on.
 */
export function loadTestEnv(input: {
  databaseUrl: string;
  directUrl: string;
  urls: Record<Platform, string>;
  encryptionKey?: string;
  /** Each worker process's HubSpot budget, `requests/milliseconds`. */
  hubspotRateLimit?: string;
}): Record<string, string> {
  assertLocalOnly(input.databaseUrl, input.directUrl, Object.values(input.urls));
  const portal = LOAD_PORTAL_ID.toString();
  return {
    DATABASE_URL: input.databaseUrl,
    DIRECT_URL: input.directUrl,
    HUBSPOT_CLIENT_ID: "mock-client",
    HUBSPOT_CLIENT_SECRET: "mock-client-secret",
    TOKEN_ENCRYPTION_KEY: input.encryptionKey ?? randomBytes(32).toString("base64"),
    HUBSPOT_API_BASE_URL: input.urls.hubspot,
    HUBSPOT_OAUTH_TOKEN_URL: `${input.urls.hubspot}/oauth/v3/token`,
    ...(input.hubspotRateLimit ? { HUBSPOT_RATE_LIMIT: input.hubspotRateLimit } : {}),
    META_DATASET_ID: MOCK_META_DATASET,
    META_CAPI_TOKEN: MOCK_META_TOKEN,
    META_TEST_EVENT_CODE: "MOCK1",
    META_GRAPH_BASE_URL: input.urls.meta,
    GADS_MANAGER_ID: "1111111111",
    GADS_CLIENT_ID: "2222222222",
    GADS_CONVERSION_ACTION_IDS: ACTION_NAMES.map((n, i) => `synthetic_${n}:${100 + i}`).join(","),
    GOOGLE_OAUTH_CLIENT_ID: "mock-google-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "mock-google-secret",
    GOOGLE_OAUTH_REFRESH_TOKEN: MOCK_GOOGLE_REFRESH_TOKEN,
    GOOGLE_OAUTH_TOKEN_URL: `${input.urls.google}/token`,
    GADS_API_BASE_URL: input.urls.google,
    HUBSPOT_SALES_SIM_SOURCE_IDS: `${portal}:${SIMULATOR_SOURCE_ID}`,
    HUBSPOT_SHOWED_STAGE_IDS: `${portal}:${SHOWED_STAGE_ID}`,
  };
}

/** A load run writes a lot and sends to whatever it is pointed at: only this machine, both ways. */
export function assertLocalOnly(
  databaseUrl: string,
  directUrl: string,
  platformUrls: readonly string[],
): void {
  assertLocalDatabase(databaseUrl);
  assertLocalDatabase(directUrl);
  for (const url of platformUrls) {
    const { hostname, protocol } = new URL(url);
    if (protocol !== "http:" || hostname !== "127.0.0.1") {
      throw new Error("load: every platform URL must be a mock server on 127.0.0.1");
    }
  }
}

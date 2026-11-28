import {
  HUBSPOT_API_VERSION,
  HubSpotApiError,
  type HubSpotClient,
  HubSpotOutcomeUnknownError,
} from "./api.ts";
import type { Account } from "./seed.ts";

/** One contact's ID is the smallest read the service keys' scopes allow. The answer is not printed. */
export const PING_PATH = `/crm/objects/${HUBSPOT_API_VERSION}/contacts?limit=1`;

export interface PingResult {
  account: Account;
  /** No answer is `unknown`, never `ok` or `failed`. */
  outcome: "ok" | "failed" | "unknown";
  status?: number;
  /** HubSpot's own error, as it came back. */
  error?: string;
}

/**
 * The daily keep-alive (`pnpm hs:ping`, sweeper.yml): one read-only GET for one account, so a developer test
 * account sees activity. Pass a client with `maxRetries: 0`, so it is exactly one request.
 */
export async function pingAccount(account: Account, client: HubSpotClient): Promise<PingResult> {
  try {
    const { status } = await client.request({ method: "GET", path: PING_PATH });
    return { account, outcome: "ok", status };
  } catch (error) {
    if (error instanceof HubSpotApiError) {
      return { account, outcome: "failed", status: error.status, error: error.body };
    }
    if (error instanceof HubSpotOutcomeUnknownError) {
      return { account, outcome: "unknown", error: error.message };
    }
    throw error;
  }
}

// `pnpm hs:ping --account demo,eval`: one read-only GET per account with its service key. Exit 0 when every
// account answered, 1 when one answered with an error, 2 when one didn't answer.
import { parseArgs } from "node:util";
import { errorText, loadEnv, logLine } from "@repo/core";
import { HUBSPOT_API_BASE_URL, HubSpotClient } from "../api.ts";
import { type PingResult, pingAccount } from "../ping.ts";
import { parseAccounts } from "../seed.ts";
import { loadDotEnv } from "./common.ts";

const USAGE = "pnpm hs:ping --account demo,eval";
loadDotEnv();

let accounts: ReturnType<typeof parseAccounts>;
try {
  const { values } = parseArgs({ options: { account: { type: "string" } } });
  accounts = parseAccounts(values.account);
} catch (error) {
  console.error(`${errorText(error)}\nusage: ${USAGE}`);
  process.exit(64);
}

const results: PingResult[] = [];
for (const account of accounts) {
  try {
    const token =
      account === "demo"
        ? loadEnv(["hubspotServiceKeyDemo"]).HUBSPOT_SERVICE_KEY_DEMO
        : loadEnv(["hubspotServiceKeyEval"]).HUBSPOT_SERVICE_KEY_EVAL;
    const { HUBSPOT_API_BASE_URL: baseUrl } = loadEnv(["hubspotApi"]);
    const client = new HubSpotClient({ token, baseUrl, maxRetries: 0 });
    const result = await pingAccount(account, client);
    const real = client.baseUrl === HUBSPOT_API_BASE_URL;
    console.log(logLine({ ...result, api: real ? baseUrl : `${baseUrl} (NOT HubSpot)` }));
    results.push(result);
  } catch (error) {
    // A missing key, for one: report it and still ping the other account.
    const result: PingResult = { account, outcome: "failed", error: (error as Error).message };
    console.log(logLine({ ...result }));
    results.push(result);
  }
}
if (results.some((r) => r.outcome === "failed")) process.exitCode = 1;
else if (results.some((r) => r.outcome === "unknown")) process.exitCode = 2;

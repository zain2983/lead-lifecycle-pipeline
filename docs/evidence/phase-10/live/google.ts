// Phase 10's live check for Google, for when the Data Manager project and the empty Ads account exist.
//   pnpm exec tsx docs/evidence/phase-10/live/google.ts validate
//   pnpm exec tsx docs/evidence/phase-10/live/google.ts ingest
//   pnpm exec tsx docs/evidence/phase-10/live/google.ts status <requestId>
// Reads the GADS_* and GOOGLE_OAUTH_* variables from the repo's .env. The client enforces ADR 0004's
// ingest rule: a labelled synthetic gclid and no userData. Every ingest must be listed in this folder.
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  createDataManagerClient,
  redactIngestRequest,
  refreshTokenSource,
  scrubGoogleResponse,
} from "../../../../packages/destinations/google-datamanager/src/index.ts";

try {
  process.loadEnvFile(path.resolve(import.meta.dirname, "../../../../.env"));
} catch {
  // The variables come from the environment.
}
const env: Record<string, string | undefined> = process.env;
const need = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const client = createDataManagerClient({
  baseUrl: env.GADS_API_BASE_URL || undefined,
  tokens: refreshTokenSource({
    clientId: need("GOOGLE_OAUTH_CLIENT_ID"),
    clientSecret: need("GOOGLE_OAUTH_CLIENT_SECRET"),
    refreshToken: need("GOOGLE_OAUTH_REFRESH_TOKEN"),
    tokenUrl: env.GOOGLE_OAUTH_TOKEN_URL || undefined,
  }),
});
const [step, requestId] = process.argv.slice(2);
const print = (value: object) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), ...value }, null, 2));

if (step === "status" && requestId) {
  const answer = await client.retrieveStatus(requestId);
  print({ requestId, ...answer, response: scrubGoogleResponse(answer.response) });
} else if (step === "validate" || step === "ingest") {
  const actions = need("GADS_CONVERSION_ACTION_IDS");
  const actionId = /(?:^|,)\s*synthetic_sql_accepted:(\d+)/.exec(actions)?.[1];
  if (!actionId) throw new Error("GADS_CONVERSION_ACTION_IDS has no synthetic_sql_accepted:<id>");
  const id = `phase-10-live-${randomUUID()}`;
  const outcome = await client.ingest(
    {
      loginAccountId: need("GADS_MANAGER_ID"),
      operatingAccountId: need("GADS_CLIENT_ID"),
      conversionActionId: actionId,
    },
    [
      {
        eventId: id,
        eventTime: new Date(Date.now() - 3_600_000),
        value: 520,
        clickIds: { gclid: `synthetic-gclid-${id}` },
        consent: { adUserData: "granted", adPersonalization: "granted" },
      },
    ],
    { validateOnly: step === "validate" },
  );
  if (outcome.status === "invalid") print({ ...outcome });
  else {
    const { request, response, ...rest } = outcome;
    print({
      transactionId: id,
      request: redactIngestRequest(request),
      response: scrubGoogleResponse(response, request),
      ...rest,
    });
  }
} else {
  console.error("usage: google.ts validate|ingest|status <requestId>");
  process.exit(64);
}

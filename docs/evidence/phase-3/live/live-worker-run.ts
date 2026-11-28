// Live evidence for Phase 3.1–3.3, the worker's half, against real HubSpot (2026-11-28). Drains the `triage`
// job that a real `object.creation` webhook from the `demo` test account left, with the real local-worker
// handler: the OAuth refresh uses the stored, encrypted install (made through /api/hubspot/oauth/start), then
// the contact is read and a `hubspot_direct` Lead is upserted. No fakes. Prints field names, states and
// booleans only: no tokens, no emails.
//
//   pnpm --filter @repo/worker exec tsx ../../docs/evidence/phase-3/live/live-worker-run.ts \
//     > docs/evidence/phase-3/live/02-live-worker-run.txt
import { localWorkerHandlers } from "../../../../apps/worker/src/handlers.ts";
import { triageDepsFromEnv } from "../../../../apps/worker/src/triage.ts";
import { loadRootEnvFile } from "../../../../packages/core/src/dotenv.ts";
import { loadEnv } from "../../../../packages/core/src/index.ts";
import { createBoss, drainQueues, TRIAGE_QUEUE } from "../../../../packages/queue/src/index.ts";

loadRootEnvFile(import.meta.dirname);
const { DIRECT_URL } = loadEnv(["databaseDirect"]);
const portalId = 248175909n; // the `demo` developer test account
const fixturePortal = "900000001"; // the signed replay's fixture portal: no install, so not drained here

const redact = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    typeof v === "bigint"
      ? v.toString()
      : typeof v === "string" && v.includes("@")
        ? "<email redacted>"
        : v,
  );

// Observe the token endpoint's answer: field names and which ones changed, never the values.
const tokenCalls: { status: number; fields: string[]; refreshTokenChanged?: boolean }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await realFetch(input, init);
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/oauth/v3/token")) {
    const sent = new URLSearchParams(String(init?.body ?? "")).get("refresh_token");
    const body = (await response
      .clone()
      .json()
      .catch(() => ({}))) as Record<string, unknown>;
    tokenCalls.push({
      status: response.status,
      fields: Object.keys(body).sort(),
      refreshTokenChanged:
        typeof body.refresh_token === "string" ? body.refresh_token !== sent : undefined,
    });
  }
  return response;
};

const deps = triageDepsFromEnv();
const { prisma } = deps;
const boss = createBoss({ mode: "worker", connectionString: DIRECT_URL });
await boss.start();

const fixtureJobs = await boss.findJobs(TRIAGE_QUEUE, { data: { portalId: fixturePortal } });
for (const job of fixtureJobs) await boss.cancel(TRIAGE_QUEUE, job.id);
console.log(
  `1. cancelled ${fixtureJobs.length} fixture-portal triage job(s) (no install for that portal)`,
);

const before = await boss.findJobs(TRIAGE_QUEUE, { data: { portalId: portalId.toString() } });
console.log(`2. demo triage jobs before: ${redact(before.map((j) => [j.id, j.state]))}`);

const lines: Record<string, unknown>[] = [];
const summary = await drainQueues(
  boss,
  localWorkerHandlers({ ...deps, log: (line) => void lines.push(line) }),
  { timeoutSeconds: 60 },
);
console.log(
  `3. drain: processed ${summary.processed}, failed ${summary.failed}, timedOut ${summary.timedOut}`,
);
for (const line of lines) console.log(`   worker log: ${redact({ ...line, ms: "<ms>" })}`);
console.log(`4. token endpoint calls: ${redact(tokenCalls)}`);

const after = await boss.findJobs(TRIAGE_QUEUE, { data: { portalId: portalId.toString() } });
console.log(`5. demo triage jobs after: ${redact(after.map((j) => [j.state, j.output]))}`);

const lead = await prisma.lead.findFirst({ where: { hubspotPortalId: portalId } });
console.log(
  `6. the Lead: ${redact({
    source: lead?.source,
    email: lead?.email,
    firstName: lead?.firstName ? "<set>" : null,
    companyName: lead?.companyName,
    jobTitle: lead?.jobTitle,
    hubspotContactId: lead?.hubspotContactId,
    piiPurgedAt: lead?.piiPurgedAt,
  })}`,
);
const token = await prisma.oAuthToken.findUniqueOrThrow({ where: { portalId } });
console.log(
  `7. oauth_token bookkeeping: ${redact({
    installedVia: token.installedVia,
    scopes: token.scopes,
    lastRefreshedAt: token.lastRefreshedAt ? "<set>" : null,
    refreshTokenRotatedAt: token.refreshTokenRotatedAt ? "<set>" : null,
    lastRefreshError: token.lastRefreshError,
    accessTokenExpiresAt: token.accessTokenExpiresAt ? "<set>" : null,
  })}`,
);

await boss.stop();
await prisma.$disconnect();

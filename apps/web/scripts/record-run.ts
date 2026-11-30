// Records the run the form shows past the daily cap: one real submission through the app's request
// handlers (the real Turnstile check with Cloudflare's dummy secret, the local database, no HubSpot portal),
// then what each destination's send job does without platform credentials. Nothing is edited by hand.
//
//   pnpm --filter @repo/web exec tsx scripts/record-run.ts
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPgPool, createPrismaClient } from "@repo/db";
import { createConversionHandler, type DeliveryDeps } from "@repo/delivery";
import { createBoss, ensureQueues, type Job } from "@repo/queue";
import { handleCollect } from "../lib/capture/collect.ts";
import { handleLead } from "../lib/lead/submit.ts";
import { turnstileVerifier } from "../lib/lead/turnstile.ts";

loadRootEnvFile(import.meta.dirname);
const { DATABASE_URL } = loadEnv(["database"]);
const prisma = createPrismaClient(DATABASE_URL);
const pool = createPgPool(DATABASE_URL, { max: 2, applicationName: "record-run" });
const boss = createBoss({ mode: "vercel", pool });
await boss.start();
await ensureQueues(boss);

const base = "http://localhost:3100";
const request = (url: string, body: unknown) =>
  new Request(`${base}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "record-run" },
    body: JSON.stringify(body),
  });
const answer = async (response: Response) => ({
  http_status: response.status,
  body: (await response.json()) as Record<string, unknown>,
});

const consent = {
  consent_ad_storage: "granted",
  consent_analytics_storage: "granted",
  consent_ad_user_data: "granted",
  consent_ad_personalization: "granted",
  consent_gpc: "false",
  banner_version: "banner-1",
};
const click = { gclid: "synthetic-recorded-gclid", fbclid: "SyntheticRecordedFbclid" };
const landing = `${base}/sites/saas?gclid=${click.gclid}&fbclid=${click.fbclid}`;
const collected = await answer(
  await handleCollect(
    request("/api/collect", { site_key: "saas", landing_url: landing, ...click, ...consent }),
    { prisma },
  ),
);
const eventId = randomUUID();
const submitted = await answer(
  await handleLead(
    request("/api/lead", {
      site_key: "saas",
      form_id: "contact",
      event_id: eventId,
      email: `recorded.${eventId.slice(0, 8)}@example.com`,
      first_name: "Recorded",
      last_name: "Run",
      session_id: collected.body.session_id,
      page_url: landing,
      ...click,
      ...consent,
      "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX",
    }),
    {
      prisma,
      boss,
      verifyTurnstile: turnstileVerifier("1x0000000000000000000000000000000AA"),
      dailyCap: 10_000,
      log: () => {},
    },
  ),
);
if (submitted.body.status !== "recorded") throw new Error(JSON.stringify(submitted));

const event = await prisma.conversionEvent.findUniqueOrThrow({ where: { eventId } });
// What the worker does with the two send jobs when no destination has credentials.
const deps: DeliveryDeps = {
  prisma,
  clientFor: () => {
    throw new Error("no HubSpot in a recorded run");
  },
  mappingFor: () => ({ salesSimulatorSourceIds: [], showedStageId: null }),
  schedule: async () => {},
  log: () => {},
};
const jobs: Record<string, unknown> = {};
for (const destination of ["google", "meta"] as const) {
  jobs[destination] = await createConversionHandler(
    destination,
    deps,
  )({
    id: "recorded",
    data: { kind: "send", conversionEventId: event.id },
  } as unknown as Job<unknown>);
}
const run = {
  recorded_at: new Date().toISOString(),
  where: "a local run: synthetic data, no CRM connected, nothing sent to an ad platform",
  collect: { http_status: collected.http_status },
  lead: submitted,
  conversion_event: {
    event_id: event.eventId,
    action: event.action,
    tier: event.tier,
    recorded_by: event.recordedBy,
    value: Number(event.value),
    currency: event.currency,
    rule_version: event.ruleVersion,
    routing_decision: event.routingDecision,
  },
  send_jobs_without_credentials: jobs,
};
const file = path.resolve(import.meta.dirname, "../lib/lead/recorded-run.json");
writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
console.log(JSON.stringify(run, null, 2));
await boss.stop();
await pool.end();
await prisma.$disconnect();

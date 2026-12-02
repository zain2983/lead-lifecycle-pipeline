// One synthetic contact in the `demo` test account, then the triage job for it, without a tunnel: the
// `object.creation` event is **built by this script** (HubSpot didn't deliver it) and handed to the web
// receiver's own intake, which stores it and enqueues the `triage` job in one transaction. Signature
// checking is the only receiver step skipped. Run from apps/web:
// Phone numbers and the email's local part are redacted in this copy: fill them in before running.
//   cp ../../docs/evidence/lead-v7-live/scripts/lead.ts zz-lead.ts && pnpm exec tsx zz-lead.ts <1|2>
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { startWebBoss, webDb } from "./lib/db.ts";
import { ingestHubSpotEvents } from "./lib/hubspot/intake.ts";

loadRootEnvFile(import.meta.dirname);
const env = loadEnv(["database", "simTriage"]);

const leads = {
  "1": {
    firstname: "Sim",
    lastname: "Versionseven",
    phone: "<redacted: a +1 201-555-01xx number>",
    company: "Indus Orchard Works",
    jobtitle: "Controller",
    city: "Karachi",
    country: "Pakistan",
    message:
      "We would like a demo this week and a quote for 25 seats. Budget is approved and we plan to start this month.",
  },
  "2": {
    firstname: "Sim",
    lastname: "Rejectseven",
    phone: "<redacted: a +1 201-555-01xx number>",
    company: "Ravi Harbor Desk",
    jobtitle: "Operations Manager",
    city: "Lahore",
    country: "Pakistan",
    message: "Please send a quote for 12 seats and book a call back this week.",
  },
} as const;
const which = process.argv[2] === "2" ? "2" : "1";
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const response = await fetch("https://api.hubapi.com/crm/v3/objects/contacts", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.HUBSPOT_SERVICE_KEY_DEMO?.trim()}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    properties: { ...leads[which], email: `<redacted>.${stamp}@lead.example.com` },
  }),
});
const created = (await response.json()) as { id?: string; createdAt?: string; message?: string };
console.log(
  JSON.stringify({
    at: new Date().toISOString(),
    msg: "contact created",
    status: response.status,
    contactId: created.id,
    createdAt: created.createdAt,
    error: response.ok ? undefined : created.message,
  }),
);
if (!response.ok || !created.id || !created.createdAt) process.exit(1);

const db = webDb(env.DATABASE_URL);
const boss = await startWebBoss(db);
try {
  const summary = await ingestHubSpotEvents(db.prisma, boss, [
    {
      // appId, subscriptionId and eventId are placeholders: no HubSpot subscription sent this.
      appId: 1,
      subscriptionId: 1,
      eventId: Number(stamp),
      portalId: Number(env.SIM_TRIAGE_PORTAL_ID),
      subscriptionType: "object.creation",
      objectTypeId: "0-1",
      objectId: Number(created.id),
      occurredAt: Date.parse(created.createdAt),
      changeSource: "SCRIPT_BUILT_EVENT",
      attemptNumber: 0,
    },
  ]);
  console.log(JSON.stringify({ at: new Date().toISOString(), msg: "intake", ...summary }));
} finally {
  await boss.stop({ timeout: 2_000 });
  await db.prisma.$disconnect();
}
process.exit(0);

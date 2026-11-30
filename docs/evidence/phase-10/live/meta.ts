// Phase 10's live checks for Meta, for when the demo-only dataset exists. Nothing here runs without it.
//   pnpm exec tsx docs/evidence/phase-10/live/meta.ts pair      the browser + server Lead pair
//   pnpm exec tsx docs/evidence/phase-10/live/meta.ts invalid   one deliberately invalid lead_id
// Reads META_DATASET_ID, META_CAPI_TOKEN and META_TEST_EVENT_CODE from the repo's .env. Prints what was
// sent and answered, redacted.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildMetaEvent,
  createMetaClient,
  type MetaServerEvent,
  redactMetaRequest,
  scrubMetaResponse,
} from "../../../../packages/destinations/meta-capi/src/index.ts";
import { hashIdentifier } from "../../../../packages/identity/src/index.ts";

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
const datasetId = need("META_DATASET_ID");
const client = createMetaClient({
  datasetId,
  accessToken: need("META_CAPI_TOKEN"),
  testEventCode: need("META_TEST_EVENT_CODE"),
  baseUrl: env.META_GRAPH_BASE_URL || undefined,
});
const email = hashIdentifier("email", "phase.ten@example.com", "meta");
if (!email) throw new Error("the synthetic email did not normalise");
const now = new Date();
const step = process.argv[2];

async function send(event: MetaServerEvent) {
  const outcome = await client.send([event]);
  console.log(
    JSON.stringify(
      {
        at: now.toISOString(),
        endpoint: new URL(client.url).origin,
        request: redactMetaRequest(outcome.request),
        status: outcome.status,
        httpStatus: outcome.httpStatus,
        response: scrubMetaResponse(outcome.response, outcome.request),
      },
      null,
      2,
    ),
  );
}

if (step === "pair") {
  const eventId = randomUUID();
  const userAgent = "synthetic-agent/1.0 (phase-10 live check)";
  const built = buildMetaEvent({
    eventId,
    action: "lead",
    sensitive: false,
    websiteEvent: true,
    eventTime: now,
    value: 104,
    limitedDataUse: false,
    eventSourceUrl: "http://localhost:8000/pair.html",
    user: { emailSha256: [email.sha256], clientUserAgent: userAgent },
  });
  if (!built.ok) throw new Error(built.problems.join("; "));
  const folder = await mkdtemp(path.join(tmpdir(), "meta-pair-"));
  // The Pixel half: the same event name and event ID, from a browser.
  writeFileSync(
    path.join(folder, "pair.html"),
    `<!doctype html><meta charset="utf-8"><title>Pixel half of the pair</title>
<p>Synthetic check. Open this tab from Events Manager's "Test events" tab.</p>
<script>
!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;
n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init', ${JSON.stringify(datasetId)});
fbq('track', 'Lead', {value: 104, currency: 'USD'}, {eventID: ${JSON.stringify(eventId)}});
</script>
`,
  );
  console.log(`1. Serve the page:  python3 -m http.server 8000 --directory ${folder}`);
  console.log("2. In Test events, open http://localhost:8000/pair.html (ad blocker off).");
  console.log(`3. The server half, event_id ${eventId}:`);
  await send(built.event);
} else if (step === "invalid") {
  // Built by hand: the pipeline never sends a lead_id.
  await send({
    event_name: "Lead",
    event_time: Math.floor(now.getTime() / 1000),
    event_id: randomUUID(),
    action_source: "system_generated",
    user_data: { lead_id: "not-a-lead-id" } as MetaServerEvent["user_data"],
  });
} else {
  console.error("usage: meta.ts pair|invalid");
  process.exit(64);
}

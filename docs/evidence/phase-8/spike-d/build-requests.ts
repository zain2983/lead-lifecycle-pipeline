// Writes Spike D's request templates next to this file. It sends nothing.
//   pnpm exec tsx docs/evidence/phase-8/spike-d/build-requests.ts
// Placeholders in angle brackets and the event times are filled in on the day (README, "Spike D").
import { writeFileSync } from "node:fs";
import path from "node:path";
import { conversionEventId } from "../../../../packages/core/src/events.ts";
import { hashIdentifier } from "../../../../packages/identity/src/index.ts";

const leadId = "d0000000-0000-4000-8000-000000000008"; // no such lead: a spike-only synthetic ID
const person = { email: "spike.d@example.com", phone: "+1 201-555-0142" };

function hash(type: "email" | "phone", destination: "google" | "meta"): string {
  const hashed = hashIdentifier(type, person[type], destination);
  if (!hashed) throw new Error(`${type} did not normalise for ${destination}`);
  return hashed.sha256;
}

const destinations = [
  {
    operatingAccount: { accountType: "GOOGLE_ADS", accountId: "<CLIENT_ACCOUNT_ID>" },
    loginAccount: { accountType: "GOOGLE_ADS", accountId: "<MANAGER_ACCOUNT_ID>" },
    productDestinationId: "<CONVERSION_ACTION_ID>",
  },
];

const event = (occurrence: string, consent: string, extra: Record<string, unknown> = {}) => ({
  transactionId: conversionEventId({ leadId, action: "showed", occurrenceKey: occurrence }),
  eventTimestamp: "<RFC3339_EVENT_TIME>",
  eventSource: "WEB",
  adIdentifiers: { gclid: `synthetic-gclid-${occurrence}` },
  conversionValue: 1,
  currency: "USD",
  consent: { adUserData: consent, adPersonalization: consent },
  ...extra,
});

const files: Record<string, unknown> = {
  // validateOnly: nothing is ingested, so synthetic userData is allowed (ADR 0004).
  "google-1-validate-userdata.json": {
    destinations,
    encoding: "HEX",
    validateOnly: true,
    events: [
      event("spike-d-userdata", "CONSENT_GRANTED", {
        userData: {
          userIdentifiers: [
            { emailAddress: hash("email", "google") },
            { phoneNumber: hash("phone", "google") },
          ],
        },
      }),
    ],
  },
  // A real ingest: synthetic gclid, no userData. Sent once as validateOnly first.
  "google-2-consent-ingest.json": {
    destinations,
    validateOnly: true,
    events: [
      event("spike-d-granted", "CONSENT_GRANTED"),
      event("spike-d-denied", "CONSENT_DENIED"),
      event("spike-d-unspecified", "CONSENT_STATUS_UNSPECIFIED"),
    ],
  },
  "meta-test-event.json": {
    data: [
      {
        event_name: "Lead",
        event_time: "<UNIX_SECONDS>",
        event_id: conversionEventId({ leadId, action: "lead" }),
        action_source: "system_generated",
        user_data: { em: [hash("email", "meta")], ph: [hash("phone", "meta")] },
      },
    ],
  },
};

for (const [name, body] of Object.entries(files)) {
  writeFileSync(path.join(import.meta.dirname, name), `${JSON.stringify(body, null, 2)}\n`);
  console.log(name);
}

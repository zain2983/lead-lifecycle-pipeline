import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HubSpotClient } from "../src/api.ts";
import { getContactById } from "../src/contact-read.ts";
import { crmEventDedupeKey } from "../src/crm-event-key.ts";
import { signatureV3, verifySignatureV3 } from "../src/signature.ts";
import { type HubSpotWebhookEvent, parseWebhookBatch } from "../src/webhook-events.ts";

/**
 * Recorded fixtures (fixtures/recorded, from the demo account, sanitized) against our code, and each
 * hand-written fixture against its recorded twin: same keys, same types, or the test says which differ.
 */
const fixtures = path.resolve(import.meta.dirname, "../fixtures");
const readText = (...parts: string[]) => readFileSync(path.join(fixtures, ...parts), "utf8");
const readJson = (...parts: string[]) => JSON.parse(readText(...parts)) as unknown;

/** key path -> JSON type. `null` is "unknown type": a recording's null may be a string elsewhere. */
function shape(
  value: unknown,
  prefix = "$",
  out: Record<string, string> = {},
): Record<string, string> {
  if (value === null) out[prefix] = "null";
  else if (Array.isArray(value)) {
    out[prefix] = "array";
    for (const item of value) shape(item, `${prefix}[]`, out);
  } else if (typeof value === "object") {
    out[prefix] = "object";
    for (const [key, inner] of Object.entries(value)) shape(inner, `${prefix}.${key}`, out);
  } else out[prefix] = typeof value;
  return out;
}

/** Human-readable differences between two shapes, empty when they match. */
function diffShapes(handWritten: unknown, recorded: unknown): string[] {
  const hand = shape(handWritten);
  const real = shape(recorded);
  const problems: string[] = [];
  for (const key of new Set([...Object.keys(hand), ...Object.keys(real)])) {
    const h = hand[key];
    const r = real[key];
    if (h === undefined) problems.push(`${key}: recorded has it (${r}), hand-written does not`);
    else if (r === undefined)
      problems.push(`${key}: hand-written has it (${h}), recorded does not`);
    else if (h !== r && h !== "null" && r !== "null")
      problems.push(`${key}: hand-written ${h}, recorded ${r}`);
  }
  return problems;
}

const recordedWebhooks = [
  "webhook-creation.json",
  "webhook-lifecyclestage-lead.json",
  "webhook-lifecyclestage-mql.json",
  "webhook-privacy-deletion.json",
];

function recordedEvents(): HubSpotWebhookEvent[] {
  return recordedWebhooks.flatMap((file) => {
    const parsed = parseWebhookBatch(readText("recorded", file));
    if (!parsed.ok) throw new Error(`${file}: ${parsed.error} ${parsed.issues?.join("; ")}`);
    return parsed.events;
  });
}

describe("recorded webhook events", () => {
  it("parse, and pass a v3 signature made with a synthetic secret", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    for (const file of recordedWebhooks) {
      const body = readText("recorded", file);
      expect(parseWebhookBatch(body), file).toMatchObject({ ok: true });
      const uri = "https://example.com/api/webhooks/hubspot";
      const timestamp = String(now);
      const signature = signatureV3({
        method: "POST",
        uri,
        rawBody: body,
        timestamp,
        clientSecret: "synthetic-secret",
      });
      expect(
        verifySignatureV3({
          method: "POST",
          uri,
          rawBody: body,
          timestamp,
          signature,
          clientSecret: "synthetic-secret",
          now,
        }),
        file,
      ).toEqual({ ok: true });
    }
  });

  it("give distinct dedupe keys, and the same key again for a retry", () => {
    const events = recordedEvents();
    const keys = events.map(crmEventDedupeKey);
    expect(new Set(keys).size).toBe(events.length);
    expect(keys.every((key) => /^v1:[0-9a-f]{64}$/.test(key))).toBe(true);
    const [first] = events;
    expect(crmEventDedupeKey({ ...first, attemptNumber: 1 } as HubSpotWebhookEvent)).toBe(keys[0]);
  });

  it("carry the facts the consumer reads", () => {
    const [creation, lead, mql, deletion] = recordedEvents();
    expect(creation).toMatchObject({
      subscriptionType: "object.creation",
      objectTypeId: "0-1",
      changeFlag: "CREATED",
    });
    expect(lead).toMatchObject({ propertyName: "lifecyclestage", propertyValue: "lead" });
    expect(mql?.occurredAt).toBeGreaterThan(lead?.occurredAt ?? 0);
    expect(deletion).toMatchObject({
      subscriptionType: "contact.privacyDeletion",
      changeFlag: "DELETED",
    });
  });
});

describe("hand-written webhook fixtures match their recorded twins", () => {
  const twinFile: Record<string, string> = {
    "object.creation": "webhook-creation.json",
    "contact.propertyChange": "webhook-lifecyclestage-mql.json",
    // No recording of a deal event exists; it follows the contact property-change shape.
    "deal.propertyChange": "webhook-lifecyclestage-mql.json",
    "contact.privacyDeletion": "webhook-privacy-deletion.json",
  };
  for (const file of [
    "contact-creation.json",
    "contact-lifecyclestage-change.json",
    "batch-mixed.json",
  ]) {
    it(file, () => {
      const events = readJson(file) as { subscriptionType: string }[];
      const problems: string[] = [];
      for (const event of events) {
        const twin = twinFile[event.subscriptionType];
        if (!twin) {
          problems.push(`${event.subscriptionType}: no recorded twin`);
          continue;
        }
        const [recorded] = readJson("recorded", twin) as unknown[];
        for (const problem of diffShapes(event, recorded))
          problems.push(`${event.subscriptionType} ${problem}`);
      }
      expect(problems, problems.join("\n")).toEqual([]);
    });
  }
});

interface Envelope {
  source: string;
  request: { path: string };
  response: { status: number; headers?: Record<string, string>; body: unknown };
}

function clientAnswering(envelope: Envelope): HubSpotClient {
  const body =
    typeof envelope.response.body === "string"
      ? envelope.response.body
      : JSON.stringify(envelope.response.body);
  const fetchStub = (async () =>
    new Response(body, {
      status: envelope.response.status,
      headers: { "content-type": "application/json", ...envelope.response.headers },
    })) as typeof fetch;
  return new HubSpotClient({ token: "synthetic-key", baseUrl: "https://x.test", fetch: fetchStub });
}

describe("recorded REST responses", () => {
  const recorded200 = readJson("recorded", "api", "contacts-get.200.json") as Envelope;
  const recorded404 = readJson("recorded", "api", "contacts-get.404.json") as Envelope;

  it("are marked as recordings", () => {
    expect(recorded200.source).toBe("recording");
    expect(recorded404.source).toBe("recording");
  });

  it("200: the contact reader returns the allow-listed properties", async () => {
    const id = recorded200.request.path.split("/").at(-1) ?? "";
    const contact = await getContactById(clientAnswering(recorded200), id);
    expect(contact?.id).toBe(id);
    expect(contact?.properties.email).toBe("recorded.fixture@example.com");
    expect(contact?.properties.company).toBeNull();
  });

  it("404 with an HTML body: not found is null, not an error", async () => {
    const id = recorded404.request.path.split("/").at(-1) ?? "";
    expect(typeof recorded404.response.body).toBe("string");
    expect(await getContactById(clientAnswering(recorded404), id)).toBeNull();
  });

  it("hand-written REST fixtures have the recorded shape", () => {
    const hand200 = readJson("api", "contacts-get.200.json") as Envelope;
    const hand404 = readJson("api", "contacts-get.404.json") as Envelope;
    const problems = [
      ...diffShapes(hand200.response.body, recorded200.response.body).map((p) => `200 ${p}`),
      ...diffShapes(hand404.response.body, recorded404.response.body).map((p) => `404 ${p}`),
    ];
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

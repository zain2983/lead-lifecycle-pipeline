import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { loadEnv, redactText } from "@repo/core";
import {
  APP_QUEUES,
  CONVERSION_RECORD_QUEUE,
  conversionJobKey,
  drainQueues,
  ensureQueues,
  type PgBoss,
  queueDefinitions,
} from "@repo/queue";
import { createIsolatedSchema, type IsolatedSchema } from "@repo/queue/testing";
import { withSpan } from "@repo/telemetry";
import { startTelemetry, type Telemetry } from "@repo/telemetry/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversionHandlers } from "../src/handlers.ts";
import { startWorld, type World } from "./helpers.ts";

// One sale end to end (docs/adr/0022): a request span, the job sent from it, the worker's handling of that
// job, routing, the ledger and the (fake) Meta send, all in one trace, with IDs only in the attributes.
const exporter = new InMemorySpanExporter();
let telemetry: Telemetry;
let world: World;
let isolated: IsolatedSchema;
let boss: PgBoss;

beforeAll(async () => {
  telemetry = startTelemetry({ service: "test", exporter });
  world = await startWorld();
  isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
  boss = isolated.boss();
  await boss.start();
  await ensureQueues(boss, queueDefinitions(APP_QUEUES));
});
afterAll(async () => {
  await isolated?.drop();
  await world?.close();
  await telemetry?.shutdown();
});

const names = (spans: readonly ReadableSpan[]) => spans.map((span) => span.name);

describe("one trace per sale", () => {
  it("follows a change from the request through the queues to the Meta send, with no personal data", async () => {
    const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
    const handlers = conversionHandlers({
      ...world.deps,
      schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
        const delay = startAfter.getTime() - world.clock.now.getTime();
        await boss.send(queue, data, {
          id,
          singletonKey,
          startAfter: new Date(Date.now() + delay),
        });
      },
    });
    const job = await world.change({ objectId: contact.id, value: "salesqualifiedlead" });
    const singletonKey = conversionJobKey(world.portalId, "contact", contact.id);

    exporter.reset();
    await withSpan(
      "route webhook",
      { route: "webhook" },
      async () => {
        await boss.send(CONVERSION_RECORD_QUEUE, job, { singletonKey });
      },
      { kind: "server" },
    );
    const drained = await drainQueues(boss, handlers, { timeoutSeconds: 20 });
    expect(drained).toMatchObject({ processed: 3, failed: 0 });
    expect(world.meta.requests).toHaveLength(1);

    const spans = exporter.getFinishedSpans();
    // Every span of this sale is in the one trace the request started.
    const root = spans.find((span) => span.name === "route webhook");
    expect(root).toBeDefined();
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
    expect(names(spans)).toEqual(
      expect.arrayContaining([
        "route webhook",
        "send conversion-record",
        "process conversion-record",
        "send conversion-meta",
        "process conversion-meta",
        "delivery.deliver",
        "routing.decide",
        "ledger.claim",
        "db.transaction ledger",
        "destination.send meta",
      ]),
    );
    // The worker's span is a child of the span that sent the job, not of nothing.
    const sent = spans.find((span) => span.name === "send conversion-record");
    const processed = spans.find((span) => span.name === "process conversion-record");
    expect(processed?.parentSpanContext?.spanId).toBe(sent?.spanContext().spanId);
    expect(sent?.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
    const send = spans.find((span) => span.name === "destination.send meta");
    expect(send?.attributes).toMatchObject({ destination: "meta" });

    // No attribute, name or event holds personal data or anything a redaction would change.
    const pii = [contact.record.person.email, contact.record.person.phone ?? "+1 201-555-0142"];
    const clickIds = [
      `synthetic-gclid-${contact.record.key}`,
      `synthetic-fbclid-${contact.record.key}`,
    ];
    pii.push(...clickIds);
    for (const span of spans) {
      const texts = [
        span.name,
        span.status.message ?? "",
        ...Object.entries(span.attributes).flatMap(([key, value]) => [key, String(value)]),
        ...span.events.flatMap((event) => [event.name, JSON.stringify(event.attributes ?? {})]),
      ];
      for (const text of texts) {
        expect(redactText(text), `${span.name}: ${text}`).toBe(text);
        for (const value of pii) expect(text).not.toContain(value);
      }
    }
  });
});

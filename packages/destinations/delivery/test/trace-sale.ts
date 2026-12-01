// `pnpm trace:local`: one synthetic sale through the real queues, handlers and ledger with the Meta, Google and
// HubSpot calls answered by the in-process fakes, exported over OTLP to the local Collector (`pnpm trace:up`).
// The first span is made here, standing in for the HTTP request. Prints the trace ID.
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import {
  APP_QUEUES,
  CONVERSION_RECORD_QUEUE,
  conversionJobKey,
  drainQueues,
  ensureQueues,
  queueDefinitions,
} from "@repo/queue";
import { createIsolatedSchema } from "@repo/queue/testing";
import { traceFields, withSpan } from "@repo/telemetry";
import { startTelemetry } from "@repo/telemetry/node";
import { conversionHandlers } from "../src/handlers.ts";
import { startWorld } from "./helpers.ts";

loadRootEnvFile(import.meta.dirname);
const telemetry = startTelemetry({
  service: "worker",
  env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318", ...process.env },
});
const world = await startWorld();
const isolated = await createIsolatedSchema(loadEnv(["database"]).DATABASE_URL);
const boss = isolated.boss();
try {
  await boss.start();
  await ensureQueues(boss, queueDefinitions(APP_QUEUES));
  const contact = world.seededContact((lead) => lead.vertical === "b2b_saas");
  const handlers = conversionHandlers({
    ...world.deps,
    schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
      const delay = startAfter.getTime() - world.clock.now.getTime();
      await boss.send(queue, data, { id, singletonKey, startAfter: new Date(Date.now() + delay) });
    },
  });
  const job = await world.change({ objectId: contact.id, value: "salesqualifiedlead" });
  const singletonKey = conversionJobKey(world.portalId, "contact", contact.id);
  let traceId: string | undefined;
  await withSpan(
    "route webhook",
    { route: "webhook" },
    async () => {
      traceId = traceFields().trace_id;
      await boss.send(CONVERSION_RECORD_QUEUE, job, { singletonKey });
    },
    { kind: "server" },
  );
  const drained = await drainQueues(boss, handlers, { timeoutSeconds: 20 });
  console.info(
    JSON.stringify({
      msg: "sale traced",
      traceId,
      ...drained,
      metaRequests: world.meta.requests.length,
    }),
  );
  console.info(`http://localhost:16686/trace/${traceId}`);
} finally {
  await isolated.drop();
  await world.close();
  await telemetry.shutdown();
}

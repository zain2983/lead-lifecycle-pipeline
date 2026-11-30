/**
 * A conversion worker in a process of its own, for the chaos suite to SIGKILL. It works one queue of an
 * isolated pg-boss schema against the parent's fakes, and prints one line when it is ready. Settings come
 * from CHAOS_WORKER (JSON). Never run by hand.
 */
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { HubSpotClient } from "@repo/crm-hubspot";
import { createPrismaClient } from "@repo/db";
import { createMetaClient } from "@repo/dest-meta-capi";
import { CONVERSION_META_QUEUE, createBoss, workQueue } from "@repo/queue";
import { createConversionHandler } from "../src/handlers.ts";

const settings = JSON.parse(process.env.CHAOS_WORKER ?? "{}") as {
  schema: string;
  hubspotUrl: string;
  metaUrl: string;
  now: string;
};
loadRootEnvFile(import.meta.dirname);
const { DATABASE_URL } = loadEnv(["database"]);
const prisma = createPrismaClient(DATABASE_URL);
const hubspot = new HubSpotClient({ token: "fake-hubspot", baseUrl: settings.hubspotUrl });
const boss = createBoss({
  mode: "vercel",
  connectionString: DATABASE_URL,
  overrides: { schema: settings.schema },
});
await boss.start();
await workQueue(
  boss,
  CONVERSION_META_QUEUE,
  createConversionHandler("meta", {
    prisma,
    clientFor: () => hubspot,
    mappingFor: () => ({ salesSimulatorSourceIds: ["5000001"], showedStageId: null }),
    meta: {
      client: createMetaClient({
        datasetId: "100000000000001",
        accessToken: "fake",
        testEventCode: "TEST1",
        baseUrl: settings.metaUrl,
        timeoutMs: 60_000,
      }),
    },
    schedule: async () => {},
    now: () => new Date(settings.now),
    log: () => {},
  }),
  { pollingIntervalSeconds: 0.5 },
);
console.log("ready");

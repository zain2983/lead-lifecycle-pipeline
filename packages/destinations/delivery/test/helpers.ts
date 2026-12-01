import { createHash, randomInt } from "node:crypto";
import { type AdDestinationName, loadEnv } from "@repo/core";
import { HubSpotClient } from "@repo/crm-hubspot";
import { type FakeHubSpot, startFakeHubSpot } from "@repo/crm-hubspot/testing";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { createDataManagerClient, refreshTokenSource } from "@repo/dest-google-datamanager";
import { startFakeDataManager } from "@repo/dest-google-datamanager/testing";
import { createMetaClient } from "@repo/dest-meta-capi";
import { startFakeMeta } from "@repo/dest-meta-capi/testing";
import { createMicrosoftAdsClient, microsoftTokenSource } from "@repo/dest-microsoft-ads";
import { startFakeMicrosoft } from "@repo/dest-microsoft-ads/testing";
import { createTikTokClient } from "@repo/dest-tiktok-events";
import { startFakeTikTok } from "@repo/dest-tiktok-events/testing";
import type { Job } from "@repo/queue";
import { demoLeads, type SyntheticLead } from "@repo/synthetic";
import { QUEUE_OF } from "../src/deliver.ts";
import type { DeliveryDeps, FollowUp } from "../src/deps.ts";
import { createConversionHandler } from "../src/handlers.ts";

/**
 * Real Postgres, in-process fakes for HubSpot and every destination. Nothing leaves the machine. Rows stay
 * behind (the ledger is append-only), so every world has its own random portal ID.
 */
export const SIMULATOR_SOURCE = "5000001";
export const SHOWED_STAGE = "900123";
export const NOW = new Date("2026-11-30T12:00:00Z");
const HOUR = 3_600_000;

export const MICROSOFT_ACCOUNT = {
  customerId: "3333333333",
  customerAccountId: "4444444444",
  developerToken: "fake-developer-token",
};
export const TIKTOK_PIXEL = { pixelCode: "FAKEPIXEL1", accessToken: "fake-tiktok-token" };

export async function startWorld(
  /** `moreDestinations`: configure Microsoft and TikTok too. Without it they are off. */
  options: { unlimitedHubSpot?: boolean; moreDestinations?: boolean } = {},
) {
  const prisma: PrismaClient = createPrismaClient(loadEnv(["database"]).DATABASE_URL);
  const portalId = BigInt(800_000_000_000 + randomInt(1_000_000_000));
  const clock = { now: new Date(NOW) };
  const now = () => clock.now;
  // A load test measures the queues, not the HubSpot client's own limiter (50 requests per 10 s).
  const rateLimit = options.unlimitedHubSpot ? { maxRequests: 1e6, windowMs: 1_000 } : undefined;
  const hubspot: FakeHubSpot = await startFakeHubSpot({
    token: "fake-hubspot",
    ...(rateLimit ? { rateLimit } : {}),
    now: () => new Date(NOW.getTime() - 48 * HOUR),
  });
  const meta = await startFakeMeta({ datasetId: "100000000000001", accessToken: "fake", now });
  const google = await startFakeDataManager();
  const microsoft = await startFakeMicrosoft(MICROSOFT_ACCOUNT);
  const tiktok = await startFakeTikTok(TIKTOK_PIXEL);
  const microsoftClient = (refreshToken: string) =>
    createMicrosoftAdsClient({
      ...MICROSOFT_ACCOUNT,
      baseUrl: microsoft.url,
      timeoutMs: 300,
      tokens: microsoftTokenSource({
        clientId: "id",
        clientSecret: "secret",
        refreshToken,
        tokenUrl: microsoft.tokenUrl,
      }),
    });
  const scheduled: FollowUp[] = [];
  const logged: Record<string, unknown>[] = [];
  const names = ["lead", "mql", "sql_accepted", "showed", "closed_won"];
  const actionIds = new Map(
    [...names, ...[1, 2, 3, 4, 5].map((n) => `stage_${n}`)].map((name, i) => [
      `synthetic_${name}`,
      String(100 + i),
    ]),
  );
  const hubspotClient = new HubSpotClient({
    token: "fake-hubspot",
    baseUrl: hubspot.url,
    ...(rateLimit ? { rateLimit } : {}),
  });
  const deps: DeliveryDeps = {
    prisma,
    clientFor: () => hubspotClient,
    mappingFor: () => ({
      salesSimulatorSourceIds: [SIMULATOR_SOURCE],
      showedStageId: SHOWED_STAGE,
    }),
    google: {
      loginAccountId: "1111111111",
      operatingAccountId: "2222222222",
      conversionActionIds: actionIds,
      client: createDataManagerClient({
        baseUrl: google.url,
        timeoutMs: 300,
        now,
        tokens: refreshTokenSource({
          clientId: "id",
          clientSecret: "secret",
          refreshToken: google.refreshToken,
          tokenUrl: google.tokenUrl,
        }),
      }),
    },
    meta: {
      client: createMetaClient({
        datasetId: "100000000000001",
        accessToken: "fake",
        testEventCode: "TEST1",
        baseUrl: meta.url,
        timeoutMs: 300,
      }),
    },
    ...(options.moreDestinations
      ? {
          microsoft: {
            customerAccountId: MICROSOFT_ACCOUNT.customerAccountId,
            client: microsoftClient(microsoft.refreshToken),
          },
          tiktok: {
            client: createTikTokClient({
              ...TIKTOK_PIXEL,
              testEventCode: "TEST1",
              baseUrl: tiktok.url,
              timeoutMs: 300,
            }),
          },
        }
      : {}),
    schedule: async (followUp) => {
      if (!scheduled.some((s) => s.id === followUp.id)) scheduled.push(followUp);
    },
    now,
    log: (line) => void logged.push(line),
  };

  let eventId = randomInt(1_000_000_000);

  /** A seeded contact in HubSpot, from the synthetic demo set. */
  function seededContact(
    pick: (lead: SyntheticLead) => boolean,
    properties: Record<string, string> = {},
    /** Another seed is another set of records, for tests that need many different leads. */
    seed = 42,
  ) {
    const record = demoLeads(seed).find(pick);
    if (!record) throw new Error("no synthetic lead matches");
    const id = hubspot.mutate.addContact(
      {
        email: record.person.email,
        phone: record.person.phone ?? "+1 201-555-0142",
        fixture_key: record.key,
        click_gclid: `synthetic-gclid-${record.key}`,
        click_fbclid: `synthetic-fbclid-${record.key}`,
        consent_ad_user_data: "granted",
        consent_ad_personalization: "granted",
        consent_gpc: "false",
        ...properties,
      },
      // Unique across worlds, since the fake always starts at the same ID.
      String(randomInt(1_000_000, 2_000_000_000)),
    );
    return { id: BigInt(id), record };
  }

  /** Store the CRM event as the intake would, and give the job it would enqueue. */
  async function change(input: {
    objectId: bigint | string;
    objectType?: "contact" | "deal";
    property?: string;
    value?: string;
    source?: string;
    sourceId?: string;
    occurredAt?: Date;
  }) {
    const objectType = input.objectType ?? "contact";
    const property = input.property ?? (objectType === "deal" ? "dealstage" : "lifecyclestage");
    const occurredAt = input.occurredAt ?? new Date(clock.now.getTime() - HOUR);
    const event = await prisma.crmEvent.create({
      data: {
        dedupeKey: `v1:${createHash("sha256").update(`test:${portalId}:${++eventId}`).digest("hex")}`,
        portalId,
        subscriptionId: 1n,
        subscriptionType: `${objectType}.propertyChange`,
        objectId: BigInt(input.objectId),
        propertyName: property,
        propertyValue: input.value ?? "salesqualifiedlead",
        eventId: BigInt(eventId),
        occurredAt,
        changeSource: input.source ?? "INTEGRATION",
        sourceId: input.sourceId ?? SIMULATOR_SOURCE,
        attemptNumber: 0,
        rawPayload: {},
      },
    });
    return {
      kind: "crm_change" as const,
      crmEventId: event.id.toString(),
      dedupeKey: event.dedupeKey,
      portalId: portalId.toString(),
      objectType,
      objectId: String(input.objectId),
      occurredAt: occurredAt.toISOString(),
    };
  }

  const run = (destination: AdDestinationName, data: object, over: Partial<DeliveryDeps> = {}) =>
    createConversionHandler(destination, { ...deps, ...over })({
      id: "job",
      name: QUEUE_OF[destination],
      data,
    } as Job<unknown>) as Promise<Record<string, string>>;

  async function rows(conversionEventId: string) {
    const where = { conversionEventId };
    return {
      status: await prisma.deliveryStatus.findMany({ where, orderBy: { destination: "asc" } }),
      attempts: await prisma.deliveryAttempt.findMany({ where, orderBy: { id: "asc" } }),
      checks: await prisma.deliveryCheck.findMany({ where, orderBy: { id: "asc" } }),
    };
  }

  /** Move the clock to a scheduled follow-up and run it. */
  async function runNext(destination: AdDestinationName = "google") {
    const followUp = scheduled.shift();
    if (!followUp) throw new Error("nothing scheduled");
    clock.now = new Date(Math.max(clock.now.getTime(), followUp.startAfter.getTime()));
    return run(destination, followUp.data);
  }

  return {
    prisma,
    portalId,
    clock,
    hubspot,
    meta,
    google,
    microsoft,
    microsoftClient,
    tiktok,
    deps,
    scheduled,
    logged,
    seededContact,
    change,
    run,
    runNext,
    rows,
    async close() {
      await Promise.all([hubspot, meta, google, microsoft, tiktok].map((fake) => fake.close()));
      await prisma.$disconnect();
    },
  };
}

export type World = Awaited<ReturnType<typeof startWorld>>;

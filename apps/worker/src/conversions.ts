import { type Env, EnvError, loadEnv } from "@repo/core";
import { HubSpotTokenManager, parseEncryptionKey, prismaOAuthTokenStore } from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import {
  conversionHandlers,
  type DeliveryDeps,
  googleFromEnv,
  metaFromEnv,
  portalMappingFromEnv,
  salesforceFromEnv,
} from "@repo/delivery";
import type { PgBoss, QueueHandlers } from "@repo/queue";

/**
 * The wiring of the conversion queues for one process (local worker, sweeper, the `conversions` compose
 * profile). Reading a deal or contact needs the HubSpot app's credentials: without them this process
 * doesn't consume the conversion queues, and their jobs wait. A destination without credentials is a
 * different case, handled per job (`waiting_for_credentials`).
 */
export interface ConversionWiring {
  prisma: PrismaClient;
  /** The started pg-boss instance, read when a follow-up is sent (a restart replaces it). */
  boss: () => PgBoss;
  transaction?: DeliveryDeps["transaction"];
  log: (event: Record<string, unknown>) => void;
  source?: Record<string, string | undefined>;
}

export function conversionHandlersFromEnv(wiring: ConversionWiring): QueueHandlers {
  const { prisma, boss, transaction, log, source = process.env } = wiring;
  let hubspot: Env<"hubspotTokenRefresh" | "hubspotApi">;
  try {
    hubspot = loadEnv(["hubspotTokenRefresh", "hubspotApi"], source);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    log({ msg: "conversion queues not consumed: HubSpot app credentials are not set" });
    return {};
  }
  const env = loadEnv(
    ["metaCapi", "googleDataManager", "conversionMapping", "salesforceMapping"],
    source,
  );
  const tokens = new HubSpotTokenManager({
    clientId: hubspot.HUBSPOT_CLIENT_ID,
    clientSecret: hubspot.HUBSPOT_CLIENT_SECRET,
    tokenUrl: hubspot.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(hubspot.TOKEN_ENCRYPTION_KEY),
    store: prismaOAuthTokenStore(prisma),
    log,
  });
  const google = googleFromEnv(env);
  const meta = metaFromEnv(env);
  log({
    msg: "conversion delivery",
    google: google ? "configured" : "waiting for credentials",
    meta: meta ? "configured" : "waiting for credentials",
  });
  return conversionHandlers({
    prisma,
    transaction,
    clientFor: (portalId) => tokens.clientFor(portalId, { baseUrl: hubspot.HUBSPOT_API_BASE_URL }),
    mappingFor: portalMappingFromEnv(env),
    google,
    meta,
    salesforce: salesforceFromEnv(env),
    schedule: async ({ queue, data, id, singletonKey, startAfter }) => {
      // The same ID twice makes one job.
      await boss().send(queue, data, { id, singletonKey, startAfter });
    },
    log,
  });
}

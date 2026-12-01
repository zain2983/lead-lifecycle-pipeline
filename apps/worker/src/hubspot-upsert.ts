import { type Env, EnvError, loadEnv, logLine } from "@repo/core";
import {
  HubSpotTokenManager,
  parseEncryptionKey,
  prismaOAuthTokenStore,
  upsertWebFormLead,
  type WebLeadUpsertDeps,
} from "@repo/crm-hubspot";
import type { PrismaClient } from "@repo/db";
import { HUBSPOT_UPSERT_QUEUE, type Job, type JobHandler, type QueueHandlers } from "@repo/queue";

/**
 * The `hubspot-upsert` queue: the web form's upsert when its inline try failed or never ran (PLAN Phase 9.4).
 * The job creates or updates the contact and stamps its ID on the Lead (`upsertWebFormLead`). Every error
 * throws, so pg-boss retries it and dead-letters it when the retries run out, where `pnpm ops replay` can
 * send it again: a portal with no install is an error here too, because dropping the job would lose a lead.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createHubSpotUpsertHandler(
  deps: WebLeadUpsertDeps & { log?: (event: Record<string, unknown>) => void },
): JobHandler {
  const log = deps.log ?? ((event) => console.info(logLine(event)));
  return async (job: Job<unknown>) => {
    const leadId = (job.data as { leadId?: unknown } | null)?.leadId;
    if (typeof leadId !== "string" || !UUID.test(leadId)) {
      throw new TypeError("hubspot-upsert job: leadId is missing or malformed");
    }
    const result = await upsertWebFormLead(deps, leadId);
    log({ msg: "hubspot upsert", jobId: job.id, ...result });
    return result;
  };
}

/** Without the HubSpot app's credentials this process doesn't consume the queue, and its jobs wait. */
export function hubspotUpsertHandlersFromEnv(wiring: {
  prisma: PrismaClient;
  transaction?: WebLeadUpsertDeps["transaction"];
  log: (event: Record<string, unknown>) => void;
  source?: Record<string, string | undefined>;
}): QueueHandlers {
  const { prisma, transaction, log, source = process.env } = wiring;
  let env: Env<"hubspotTokenRefresh" | "hubspotApi">;
  try {
    env = loadEnv(["hubspotTokenRefresh", "hubspotApi"], source);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    log({ msg: "hubspot-upsert not consumed: HubSpot app credentials are not set" });
    return {};
  }
  const tokens = new HubSpotTokenManager({
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    tokenUrl: env.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
    rateLimit: env.HUBSPOT_RATE_LIMIT,
    store: prismaOAuthTokenStore(prisma),
    log,
  });
  return {
    [HUBSPOT_UPSERT_QUEUE]: createHubSpotUpsertHandler({
      prisma,
      transaction,
      clientFor: (portalId) => tokens.clientFor(portalId, { baseUrl: env.HUBSPOT_API_BASE_URL }),
      log,
    }),
  };
}

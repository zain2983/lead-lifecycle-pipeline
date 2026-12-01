import { type Env, loadEnv, logLine } from "@repo/core";
import {
  type HubSpotClient,
  HubSpotNotInstalledError,
  HubSpotTokenManager,
  type LeadUpsertDeps,
  type LeadUpsertOutcome,
  parseEncryptionKey,
  prismaOAuthTokenStore,
  upsertHubSpotDirectLead,
} from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import type { Job, JobHandler, TriageJobData } from "@repo/queue";
import { type ProposeDeps, type ProposeOutcome, startProposalRun } from "./propose.ts";

/**
 * The `triage` queue's handler: make sure the contact has a `hubspot_direct` Lead (read the contact through
 * the portal's OAuth install, then upsert), then start the Sim `propose` run for it (propose.ts). Only the
 * local worker consumes `triage` (sweepOnce refuses it).
 *
 * The Lead step lives here and not in the webhook, because the webhook payload has no email and the receiver
 * must not call HubSpot inline (a change to PLAN 3.3).
 *
 * A HubSpot or Sim error, or a call with no answer, throws: the job fails, pg-boss retries it per the queue's
 * policy and dead-letters it when the retries run out. A skip is a completed job with its reason as the
 * output. A portal with no install is a skip too (`no_install`), because a retry can't fix it (docs/adr/0002).
 * A skipped job isn't replayable: after installing, the contact needs a new event. The job never waits for the
 * run or for the person who approves it.
 */

export interface TriageDeps {
  prisma: PrismaClient;
  /** Prisma's interactive-transaction limits, for a worker far from the database. */
  transaction?: LeadUpsertDeps["transaction"];
  /** A HubSpot client acting for one portal. */
  clientFor: (portalId: bigint) => HubSpotClient;
  /** Where proposal runs go. Absent (offline checks of the Lead step): no run is started. */
  sim?: Pick<ProposeDeps, "sim" | "workflowId" | "version" | "portalId">;
  log?: (event: Record<string, unknown>) => void;
}

const defaultLog = (event: Record<string, unknown>) => console.info(logLine(event));

export function parseTriageJob(data: unknown): {
  crmEventId: bigint;
  portalId: bigint;
  contactId: bigint;
  dedupeKey: string;
} {
  const job = (data ?? {}) as Partial<Record<keyof TriageJobData, unknown>>;
  const id = (name: keyof TriageJobData) => {
    const value = job[name];
    if (typeof value !== "string" || !/^\d+$/.test(value)) {
      throw new TypeError(`triage job: ${name} must be a numeric string`);
    }
    return BigInt(value);
  };
  if (typeof job.dedupeKey !== "string" || job.dedupeKey === "") {
    throw new TypeError("triage job: dedupeKey must be a non-empty string");
  }
  return {
    crmEventId: id("crmEventId"),
    portalId: id("portalId"),
    contactId: id("contactId"),
    dedupeKey: job.dedupeKey,
  };
}

export type TriageOutcome = (LeadUpsertOutcome | { outcome: "skipped"; reason: "no_install" }) &
  Partial<ProposeOutcome>;

export function createTriageHandler(deps: TriageDeps): JobHandler {
  const log = deps.log ?? defaultLog;
  return async (job: Job<unknown>): Promise<TriageOutcome> => {
    const input = parseTriageJob(job.data);
    const started = performance.now();
    let result: TriageOutcome;
    try {
      result = await upsertHubSpotDirectLead(
        {
          prisma: deps.prisma,
          hubspot: deps.clientFor(input.portalId),
          transaction: deps.transaction,
        },
        input,
      );
    } catch (error) {
      if (!(error instanceof HubSpotNotInstalledError)) throw error;
      result = { outcome: "skipped", reason: "no_install" };
    }
    if (deps.sim && result.outcome !== "skipped") {
      const proposal = await startProposalRun(
        { prisma: deps.prisma, transaction: deps.transaction, ...deps.sim },
        { ...input, crmEventKey: input.dedupeKey, leadId: result.leadId },
      );
      result = { ...result, ...proposal } as TriageOutcome;
    }
    log({
      msg: "triage lead upsert",
      jobId: job.id,
      crmEventId: input.crmEventId.toString(),
      portalId: input.portalId.toString(),
      contactId: input.contactId.toString(),
      ...result,
      ms: Math.round(performance.now() - started),
    });
    return result;
  };
}

/** Production wiring: the refresh credentials, the stored installs, and HubSpot's API. */
export function triageDepsFromEnv(
  env: Env<"database" | "hubspotTokenRefresh" | "hubspotApi"> = loadEnv([
    "database",
    "hubspotTokenRefresh",
    "hubspotApi",
  ]),
  prisma: PrismaClient = createPrismaClient(env.DATABASE_URL),
): TriageDeps & { tokens: HubSpotTokenManager } {
  const tokens = new HubSpotTokenManager({
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    tokenUrl: env.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
    rateLimit: env.HUBSPOT_RATE_LIMIT,
    store: prismaOAuthTokenStore(prisma),
    log: defaultLog,
  });
  return {
    prisma,
    tokens,
    clientFor: (portalId) => tokens.clientFor(portalId, { baseUrl: env.HUBSPOT_API_BASE_URL }),
  };
}

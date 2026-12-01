import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { type ClickIds, errorText, loadEnv, resolveClickIds } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import {
  getConversionContact,
  HubSpotTokenManager,
  parseEncryptionKey,
  prismaOAuthTokenStore,
} from "@repo/crm-hubspot";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import {
  destinationRef,
  gohighlevelFromEnv,
  googleFromEnv,
  parsePortalPairs,
  salesforceFromEnv,
} from "@repo/delivery";
import { type CrmReader, formatTrace, trace } from "@repo/reconciliation";
import { drillDir, readDrillManifest } from "./drill-scope.ts";
import { parseReconcileArgs, reconcileOptions } from "./reconcile.ts";

export const TRACE_USAGE = `usage: pnpm ops trace --sample <n> [--seed <n>] [--days <n> | --from <date> --to <date>]
                       [--read-crm] [--json] [--out <file>] [--drill <seed>]

  trace          sample accepted and missing, recent and old records, check each handoff and name the first
                 broken one. Read-only. --read-crm also reads each sampled contact from HubSpot (needs the
                 app's credentials); without it that check shows "?".`;

export function parseTraceArgs(argv: readonly string[]) {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      sample: { type: "string" },
      seed: { type: "string", default: "1" },
      days: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      "read-crm": { type: "boolean" },
      json: { type: "boolean" },
      out: { type: "string" },
      drill: { type: "string" },
    },
    strict: true,
  });
  const sample = Number(values.sample);
  const seed = Number(values.seed);
  if (!Number.isInteger(sample) || sample < 1 || sample > 200) {
    throw new Error(`--sample must be 1 to 200\n\n${TRACE_USAGE}`);
  }
  if (!Number.isSafeInteger(seed))
    throw new Error(`--seed must be a whole number\n\n${TRACE_USAGE}`);
  const range = parseReconcileArgs(
    (["days", "from", "to", "drill"] as const).flatMap((n) =>
      values[n] === undefined ? [] : [`--${n}`, values[n]],
    ),
  );
  return {
    range,
    sample,
    seed,
    readCrm: values["read-crm"] ?? false,
    json: values.json ?? false,
    out: values.out,
  };
}

/** A drill's saved copy of its mock CRM: the click properties of each contact. */
function snapshotReader(seed: number): CrmReader | undefined {
  const file = path.join(drillDir(seed), "crm-contacts.json");
  if (!existsSync(file)) return undefined;
  const contacts = JSON.parse(readFileSync(file, "utf8")) as Record<string, ClickIds>;
  return async (_portal, contact) => contacts[contact.toString()] ?? null;
}

function hubspotReader(prisma: PrismaClient): CrmReader {
  const env = loadEnv(["hubspotTokenRefresh", "hubspotApi"]);
  const tokens = new HubSpotTokenManager({
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    tokenUrl: env.HUBSPOT_OAUTH_TOKEN_URL,
    encryptionKey: parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY),
    rateLimit: env.HUBSPOT_RATE_LIMIT,
    store: prismaOAuthTokenStore(prisma),
    log: () => {},
  });
  return async (portal, id) => {
    const contact = await getConversionContact(
      tokens.clientFor(portal, { baseUrl: env.HUBSPOT_API_BASE_URL }),
      id,
    );
    if (!contact) return null;
    const p = contact.properties;
    return resolveClickIds({
      gclid: p.click_gclid,
      gbraid: p.click_gbraid,
      wbraid: p.click_wbraid,
      fbclid: p.click_fbclid,
      fbc: p.click_fbc,
    });
  };
}

export async function runTrace(args: ReturnType<typeof parseTraceArgs>): Promise<boolean> {
  loadRootEnvFile();
  const env = loadEnv([
    "database",
    "conversionMapping",
    "salesforceMapping",
    "gohighlevelMapping",
    "googleDataManager",
  ]);
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const { drill } = args.range;
    const options = reconcileOptions(args.range, env);
    const simulator =
      drill === undefined
        ? parsePortalPairs("HUBSPOT_SALES_SIM_SOURCE_IDS", env.HUBSPOT_SALES_SIM_SOURCE_IDS)
        : new Map([
            [readDrillManifest(drill).portalId, [readDrillManifest(drill).simulatorSourceId]],
          ]);
    const google = drill === undefined ? googleFromEnv(env) : undefined;
    const result = await trace(prisma, {
      ...options,
      salesforce: salesforceFromEnv(env)?.config,
      gohighlevel: gohighlevelFromEnv(env)?.config,
      sample: args.sample,
      seed: args.seed,
      simulatorSourceIds: simulator,
      readCrm:
        drill !== undefined
          ? snapshotReader(drill)
          : args.readCrm
            ? hubspotReader(prisma)
            : undefined,
      googleActionRef: google
        ? (name) => {
            const conversionActionId = google.conversionActionIds.get(name);
            return conversionActionId
              ? destinationRef({ ...google, conversionActionId })
              : undefined;
          }
        : undefined,
    });
    const output = args.json ? `${JSON.stringify(result, null, 2)}\n` : formatTrace(result);
    if (args.out) writeFileSync(args.out, output);
    console.log(output);
    return true;
  } catch (error) {
    console.error(errorText(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}

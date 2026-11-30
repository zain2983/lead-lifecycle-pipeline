import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { parsePortalPairs } from "@repo/delivery";
import {
  addDays,
  dateInZone,
  formatReport,
  isDate,
  type ReconcileOptions,
  reconcile,
} from "@repo/reconciliation";
import { readDrillManifest } from "./drill-scope.ts";

export const RECONCILE_USAGE = `usage: pnpm ops reconcile [--date <YYYY-MM-DD> | --from <date> --to <date> | --days <n>]
                         [--tz <zone>] [--by-date] [--json] [--out <file>] [--no-write] [--drill <seed>]

  reconcile      count every record by click date, conversion action and destination, hop by hop; split each
                 gap into "excluded by policy" and "lost or pending"; store the run and print the report.
                 Default: the 30 click dates ending yesterday (UTC). Exit 1 if the unexplained gap is not 0.
                 --drill reads a drill's own data (pnpm scenario random).`;

export interface ReconcileArgs {
  date?: string;
  from?: string;
  to?: string;
  days: number;
  timeZone: string;
  byDate: boolean;
  json: boolean;
  out?: string;
  write: boolean;
  drill?: number;
}

export function parseReconcileArgs(argv: readonly string[]): ReconcileArgs {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      date: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      days: { type: "string" },
      tz: { type: "string", default: "UTC" },
      "by-date": { type: "boolean" },
      json: { type: "boolean" },
      out: { type: "string" },
      "no-write": { type: "boolean" },
      drill: { type: "string" },
    },
    strict: true,
  });
  const bad = (message: string) => new Error(`${message}\n\n${RECONCILE_USAGE}`);
  for (const name of ["date", "from", "to"] as const) {
    const value = values[name];
    // An empty value is "not given": the scheduled workflow passes empty inputs.
    if (value && !isDate(value)) throw bad(`--${name} must be a date, YYYY-MM-DD`);
  }
  const { date, from, to } = values;
  if (date && (from || to || values.days)) throw bad("--date goes alone");
  if (Boolean(from) !== Boolean(to)) throw bad("--from and --to go together");
  if (from && to && to < from) throw bad("--to is before --from");
  const days = values.days ? Number(values.days) : 30;
  if (!Number.isInteger(days) || days < 1 || days > 400) throw bad("--days must be 1 to 400");
  try {
    new Intl.DateTimeFormat("en", { timeZone: values.tz });
  } catch {
    throw bad(`unknown time zone ${values.tz}`);
  }
  const drill = values.drill === undefined ? undefined : Number(values.drill);
  if (drill !== undefined && !(Number.isSafeInteger(drill) && drill >= 0)) {
    throw bad("--drill takes the drill's seed");
  }
  return {
    date: date || undefined,
    from: from || undefined,
    to: to || undefined,
    days,
    timeZone: values.tz,
    byDate: values["by-date"] ?? false,
    json: values.json ?? false,
    out: values.out,
    write: !values["no-write"],
    drill,
  };
}

/** The click dates and scope to reconcile. */
export function reconcileOptions(
  args: ReconcileArgs,
  env: { HUBSPOT_SHOWED_STAGE_IDS?: string },
  now = new Date(),
): ReconcileOptions {
  const drill = args.drill === undefined ? undefined : readDrillManifest(args.drill);
  const at = drill ? new Date(drill.now) : now;
  const yesterday = addDays(dateInZone(at, args.timeZone), -1);
  const to = args.date ?? args.to ?? drill?.to ?? yesterday;
  const from = args.date ?? args.from ?? drill?.from ?? addDays(to, 1 - args.days);
  const showed = drill
    ? new Map([[drill.portalId, drill.showedStageId]])
    : new Map(
        [...parsePortalPairs("HUBSPOT_SHOWED_STAGE_IDS", env.HUBSPOT_SHOWED_STAGE_IDS)].map(
          ([portal, ids]) => [portal, ids[0] ?? ""],
        ),
      );
  return {
    from,
    to,
    timeZone: args.timeZone,
    now: at,
    showedStageIds: showed,
    write: args.write,
    ...(drill
      ? {
          scope: { siteIds: drill.siteIds, portalIds: [BigInt(drill.portalId)] },
          pgBossSchema: drill.pgBossSchema,
        }
      : {}),
  };
}

export async function runReconcile(args: ReconcileArgs): Promise<boolean> {
  loadRootEnvFile();
  const env = loadEnv(["database", "conversionMapping"]);
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const report = await reconcile(prisma, reconcileOptions(args, env));
    const output = args.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatReport(report, { byDate: args.byDate });
    if (args.out) writeFileSync(args.out, output);
    console.log(output);
    return report.unexplainedGap === 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await prisma.$disconnect();
  }
}

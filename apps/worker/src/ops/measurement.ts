import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { errorText, loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import {
  addDays,
  dateInZone,
  formatMeasurement,
  isDate,
  measurementReport,
} from "@repo/reconciliation";
import { readDrillManifest } from "./drill-scope.ts";

export const MEASUREMENT_USAGE = `usage: pnpm ops measurement [--days <n>] [--to <YYYY-MM-DD>] [--json] [--out <file>] [--drill <seed>]

  measurement    compare the ledger with the measurement plan (ADR 0021), per destination and action: volume
                 against each platform's guidance, sent values against the configured rule, conversions later
                 than the attribution window, primary actions with nothing sent, and match quality. Read-only.
                 Default: the 30 days (UTC) ending yesterday. --drill reads a drill's own data.`;

export interface MeasurementArgs {
  days: number;
  to?: string;
  json: boolean;
  out?: string;
  drill?: number;
}

export function parseMeasurementArgs(argv: readonly string[]): MeasurementArgs {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      days: { type: "string" },
      to: { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
      drill: { type: "string" },
    },
    strict: true,
  });
  const bad = (message: string) => new Error(`${message}\n\n${MEASUREMENT_USAGE}`);
  if (values.to && !isDate(values.to)) throw bad("--to must be a date, YYYY-MM-DD");
  const days = values.days ? Number(values.days) : 30;
  if (!Number.isInteger(days) || days < 1 || days > 400) throw bad("--days must be 1 to 400");
  const drill = values.drill === undefined ? undefined : Number(values.drill);
  if (drill !== undefined && !(Number.isSafeInteger(drill) && drill >= 0)) {
    throw bad("--drill takes the drill's seed");
  }
  return {
    days,
    to: values.to || undefined,
    json: values.json ?? false,
    out: values.out,
    drill,
  };
}

/** True when the report was made. A flag is a finding, not a failure. */
export async function runMeasurement(args: MeasurementArgs): Promise<boolean> {
  loadRootEnvFile();
  const env = loadEnv(["database"]);
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const drill = args.drill === undefined ? undefined : readDrillManifest(args.drill);
    const now = drill ? new Date(drill.now) : new Date();
    const report = await measurementReport(prisma, {
      days: args.days,
      to: args.to ?? drill?.to ?? addDays(dateInZone(now, "UTC"), -1),
      now,
      siteIds: drill?.siteIds,
    });
    const output = args.json ? `${JSON.stringify(report, null, 2)}\n` : formatMeasurement(report);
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

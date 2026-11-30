import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { errorText, loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient } from "@repo/db";
import { drillDir } from "../ops/drill-scope.ts";
import { createDrill } from "./drill.ts";

export const DRILL_USAGE = `usage: pnpm scenario random --seed <n>    make a drill: 14 days of traffic with one unknown broken install
       pnpm scenario reveal --seed <n>    show a drill's answer (after writing your note)`;

const clean = (argv: readonly string[]) => argv.filter((a) => a !== "--");

export function isDrillCommand(argv: readonly string[]): boolean {
  return ["random", "reveal"].includes(clean(argv)[0] ?? "");
}

export function parseDrillArgs(argv: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: clean(argv),
    allowPositionals: true,
    options: { seed: { type: "string" } },
  });
  const [command] = positionals;
  const seed = Number(values.seed);
  if (
    positionals.length !== 1 ||
    (command !== "random" && command !== "reveal") ||
    !values.seed ||
    !Number.isSafeInteger(seed) ||
    seed < 0
  ) {
    throw new Error(DRILL_USAGE);
  }
  return { command, seed } as const;
}

/** Returns the process exit code. */
export async function runDrillCommand(argv: readonly string[]): Promise<number> {
  let args: ReturnType<typeof parseDrillArgs>;
  try {
    args = parseDrillArgs(argv);
  } catch (error) {
    console.error(errorText(error, 1_000));
    return 64;
  }
  if (args.command === "reveal") {
    try {
      const encoded = readFileSync(path.join(drillDir(args.seed), "answer.b64"), "utf8");
      console.log(Buffer.from(encoded, "base64").toString("utf8"));
      return 0;
    } catch {
      console.error(`no drill for seed ${args.seed}`);
      return 1;
    }
  }
  loadRootEnvFile();
  const env = loadEnv(["database", "databaseDirect"]);
  const prisma = createPrismaClient(env.DATABASE_URL);
  try {
    const { dir } = await createDrill({
      prisma,
      connectionString: env.DIRECT_URL,
      databaseUrl: env.DATABASE_URL,
      seed: args.seed,
      log: (line) => console.log(line),
    });
    console.log(`Drill ready. Read ${path.join(dir, "brief.md")} and start your clock.`);
    return 0;
  } catch (error) {
    console.error(errorText(error));
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

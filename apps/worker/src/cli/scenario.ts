// pnpm scenario sales --days N [--simulate-triage] [--limit 5] [--seed 42] [--dry-run]
// pnpm scenario random --seed N    (a timed drill: ../scenario/drill-cli.ts)
// pnpm scenario reveal --seed N
// pnpm scenario load --events N --seed N    (the load test: ../load/cli.ts)
//
// The sales simulator (PLAN Phase 10.5). `demo` account only. Exit 0 / 1 (a write failed) / 2 (an
// unknown outcome: re-run it, it reads before it writes).
import { parseArgs } from "node:util";
import { errorText, loadEnv, redactText } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { HUBSPOT_API_BASE_URL, HubSpotClient } from "@repo/crm-hubspot";
import { parsePortalPairs } from "@repo/delivery";
import { runLoadCommand } from "../load/cli.ts";
import { isDrillCommand, runDrillCommand } from "../scenario/drill-cli.ts";
import { runSales } from "../scenario/sales.ts";

const USAGE =
  "usage: pnpm scenario sales --days <n> [--simulate-triage] [--limit <n>] [--seed <n>] [--dry-run]";
const DEMO_PORTAL = "248175909";

function parse() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    allowPositionals: true,
    options: {
      days: { type: "string" },
      seed: { type: "string", default: "42" },
      limit: { type: "string", default: "5" },
      "simulate-triage": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const whole = (name: "days" | "seed" | "limit") => {
    const value = Number(values[name]);
    if (values[name] === undefined || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(`--${name} must be a non-negative whole number`);
    }
    return value;
  };
  if (positionals.join(" ") !== "sales") throw new Error("the only scenario is: sales");
  return {
    days: whole("days"),
    seed: whole("seed"),
    limit: whole("limit"),
    simulateTriage: values["simulate-triage"] === true,
    dryRun: values["dry-run"] === true,
  };
}

if (process.argv.slice(2).find((arg) => arg !== "--") === "load") {
  process.exit(await runLoadCommand(process.argv.slice(2)));
}

if (isDrillCommand(process.argv.slice(2))) {
  process.exit(await runDrillCommand(process.argv.slice(2)));
}

let args: ReturnType<typeof parse>;
try {
  args = parse();
} catch (error) {
  console.error(`${errorText(error)}\n${USAGE}`);
  process.exit(64);
}

loadRootEnvFile();
const env = loadEnv(["salesSimulator", "hubspotApi", "conversionMapping"]);
const showedStageId =
  parsePortalPairs("HUBSPOT_SHOWED_STAGE_IDS", env.HUBSPOT_SHOWED_STAGE_IDS).get(
    DEMO_PORTAL,
  )?.[0] ?? null;
const log = (line: string) => console.log(redactText(line));
const client = (token: string) =>
  new HubSpotClient({
    token,
    baseUrl: env.HUBSPOT_API_BASE_URL,
    rateLimit: env.HUBSPOT_RATE_LIMIT,
    log: (l) => log(`  ... ${l}`),
  });
const ownKey =
  env.HUBSPOT_SALES_SIM_KEY_DEMO && env.HUBSPOT_SALES_SIM_KEY_DEMO !== env.HUBSPOT_SERVICE_KEY_DEMO
    ? env.HUBSPOT_SALES_SIM_KEY_DEMO
    : undefined;
const real = env.HUBSPOT_API_BASE_URL.replace(/\/+$/, "") === HUBSPOT_API_BASE_URL;

log(
  `scenario  sales  days ${args.days}  limit ${args.limit}${args.simulateTriage ? "  simulate-triage" : ""}${args.dryRun ? "  (dry run: reads only)" : ""}`,
);
log(
  `target    ${env.HUBSPOT_API_BASE_URL} (${real ? "HubSpot, demo account" : "NOT HubSpot: HUBSPOT_API_BASE_URL override"})`,
);
log(
  ownKey
    ? "keys      sales writes use HUBSPOT_SALES_SIM_KEY_DEMO (redacted)"
    : "keys      no simulator key of its own: sales writes use HUBSPOT_SERVICE_KEY_DEMO (redacted), so " +
        "they will NOT count as sales outcomes (docs/signal-design.md, section 6)",
);

const integration = client(env.HUBSPOT_SERVICE_KEY_DEMO);
try {
  const summary = await runSales(
    { integration, sales: ownKey ? client(ownKey) : integration, log },
    { ...args, showedStageId },
  );
  process.exit(summary.failed > 0 ? 1 : summary.unknown > 0 ? 2 : 0);
} catch (error) {
  log(`error     ${errorText(error)}`);
  process.exit(1);
}

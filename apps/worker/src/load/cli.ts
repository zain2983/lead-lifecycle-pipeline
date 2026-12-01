import { parseArgs } from "node:util";
import { errorText } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { RETRY_AFTER_SECONDS } from "./faults.ts";
import { type LoadArgs, MAX_WORKERS, runLoad } from "./run.ts";

/** A run measures the pipeline unless told to measure it under a budget. */
export const DEFAULT_LOAD_BUDGET = "1000/1000";

export const LOAD_USAGE = `usage: pnpm scenario load --events <n> --seed <n> [--workers 1-${MAX_WORKERS}] [--concurrency <n>]
                          [--hubspot-budget <requests>/<ms>] [--retry-after <s>] [--no-faults] [--out <dir>]

  load           about <n> synthetic conversions through the real queues and workers, against local mock
                 HubSpot, Meta and Google servers. Needs an empty, migrated database on localhost.
                 Each worker process keeps to --hubspot-budget (default ${DEFAULT_LOAD_BUDGET}: as good as none);
                 the mocks' 429s ask for --retry-after seconds (default ${RETRY_AFTER_SECONDS}).
                 Writes its measurements to <dir> (default tmp/load).`;

export function parseLoadArgs(argv: readonly string[]): LoadArgs {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--" && a !== "load"),
    options: {
      events: { type: "string" },
      seed: { type: "string" },
      workers: { type: "string", default: "4" },
      concurrency: { type: "string", default: "4" },
      "no-faults": { type: "boolean", default: false },
      "hubspot-budget": { type: "string", default: DEFAULT_LOAD_BUDGET },
      "retry-after": { type: "string", default: String(RETRY_AFTER_SECONDS) },
      out: { type: "string", default: "tmp/load" },
    },
    strict: true,
  });
  const budget = values["hubspot-budget"];
  if (!/^[1-9]\d{0,6}\/[1-9]\d{0,6}$/.test(budget)) {
    throw new Error(`--hubspot-budget must be requests/milliseconds\n\n${LOAD_USAGE}`);
  }
  const whole = (
    name: "events" | "seed" | "workers" | "concurrency" | "retry-after",
    min: number,
    max: number,
  ) => {
    const value = Number(values[name]);
    if (!values[name] || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`--${name} must be a whole number from ${min} to ${max}\n\n${LOAD_USAGE}`);
    }
    return value;
  };
  return {
    events: whole("events", 1, 1_000_000),
    seed: whole("seed", 0, 999_999_999),
    workers: whole("workers", 1, MAX_WORKERS),
    concurrency: whole("concurrency", 1, 10),
    faults: !values["no-faults"],
    hubspotBudget: budget,
    retryAfter: whole("retry-after", 1, 60),
    out: values.out,
  };
}

export async function runLoadCommand(argv: readonly string[]): Promise<number> {
  let args: LoadArgs;
  try {
    args = parseLoadArgs(argv);
  } catch (error) {
    console.error(errorText(error, 4_000));
    return 64;
  }
  try {
    loadRootEnvFile();
    const result = await runLoad(args);
    const failed = result.commands.some((c) => c.exitCode !== 0);
    return failed || result.mock.violations.length > 0 || result.ledger.sentTwice > 0 ? 1 : 0;
  } catch (error) {
    console.error(errorText(error, 4_000));
    return 1;
  }
}

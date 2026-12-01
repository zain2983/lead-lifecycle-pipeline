import { errorText } from "@repo/core";
import { ALERTS_USAGE, parseAlertsArgs, runAlerts } from "./alerts.ts";
import { ERASE_USAGE, parseEraseArgs, runErase } from "./erase.ts";
import { HEARTBEAT_USAGE, parseHeartbeatArgs, runHeartbeat } from "./heartbeat.ts";
import { main } from "./main.ts";
import { MEASUREMENT_USAGE, parseMeasurementArgs, runMeasurement } from "./measurement.ts";
import { parseReconcileArgs, RECONCILE_USAGE, runReconcile } from "./reconcile.ts";
import { parseRetentionArgs, RETENTION_USAGE, runRetention } from "./retention.ts";
import { parseTraceArgs, runTrace, TRACE_USAGE } from "./trace.ts";

/**
 * Phase 13's operator commands, registered here rather than in main.ts. Anything else goes to `main`.
 */
async function command<A>(
  argv: readonly string[],
  parse: (argv: readonly string[]) => A,
  run: (args: A) => Promise<boolean>,
): Promise<number> {
  let args: A;
  try {
    args = parse(argv);
  } catch (error) {
    console.error(errorText(error, 4_000));
    return 2;
  }
  return (await run(args)) ? 0 : 1;
}

export const PHASE13_USAGE = [
  RECONCILE_USAGE,
  MEASUREMENT_USAGE,
  TRACE_USAGE,
  ALERTS_USAGE,
  HEARTBEAT_USAGE,
  RETENTION_USAGE,
  ERASE_USAGE,
].join("\n\n");

export async function dispatch(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === "reconcile") return command(rest, parseReconcileArgs, runReconcile);
  if (name === "measurement") return command(rest, parseMeasurementArgs, runMeasurement);
  if (name === "trace") return command(rest, parseTraceArgs, runTrace);
  if (name === "alerts") return command(rest, parseAlertsArgs, runAlerts);
  if (name === "heartbeat") return command(rest, parseHeartbeatArgs, runHeartbeat);
  if (name === "retention") return command(rest, parseRetentionArgs, runRetention);
  if (name === "erase") return command(rest, parseEraseArgs, runErase);
  const code = await main(argv);
  // `main` printed its own commands for an unknown one: add these.
  if (code === 2 && !name) console.error(`\n${PHASE13_USAGE}`);
  return code;
}

import { parseArgs } from "node:util";
import { loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { heartbeatPing } from "@repo/reconciliation";

export const HEARTBEAT_USAGE = `usage: pnpm ops heartbeat

  heartbeat      tell Better Stack the sweeper ran (BETTERSTACK_HEARTBEAT_URL; skipped while unset). The
                 sweeper workflow runs it last, and only after every earlier step succeeded.`;

export function parseHeartbeatArgs(argv: readonly string[]): Record<string, never> {
  parseArgs({ args: [...argv], options: {}, strict: true });
  return {};
}

export async function runHeartbeat(): Promise<boolean> {
  loadRootEnvFile();
  // The workflow passes an empty string while the secret is unset.
  const url = process.env.BETTERSTACK_HEARTBEAT_URL?.trim();
  const env = loadEnv(["betterStack"], { BETTERSTACK_HEARTBEAT_URL: url || undefined });
  const delivery = await heartbeatPing(env.BETTERSTACK_HEARTBEAT_URL, true);
  console.log(logLine({ heartbeat: delivery }));
  return delivery.outcome === "off" || delivery.outcome === "sent";
}

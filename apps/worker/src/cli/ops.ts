// Operations CLI: `pnpm ops <command>`. Spike A adds `sweep --once`; Phase 4 adds `queues` and `replay`;
// Phase 13's commands are in ops/phase13.ts, which hands the rest to ops/main.ts.
import { loadEnv } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { cronMonitorsEnabled } from "@repo/telemetry/sentry";
import { Sentry, startObservability } from "../observability.ts";
import { cronMonitors, cronRunner, unmonitored } from "../ops/monitor.ts";
import { dispatch } from "../ops/phase13.ts";

loadRootEnvFile();
const observability = startObservability("ops");
// Scheduled commands (ops/monitor.ts) check in to Sentry cron monitors outside development.
const runner = cronMonitorsEnabled(observability.settings)
  ? cronRunner(
      (checkIn, config) => Sentry.captureCheckIn(checkIn, config),
      cronMonitors(loadEnv(["sweepDispatch"]).SWEEP_DISPATCH),
    )
  : unmonitored;

try {
  process.exitCode = await dispatch(process.argv.slice(2), runner);
} finally {
  await observability.shutdown();
}

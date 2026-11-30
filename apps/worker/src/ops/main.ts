import { errorText } from "@repo/core";
import { BACKFILL_USAGE, parseBackfillArgs, runBackfill } from "./backfill.ts";
import { CORRECTIONS_USAGE, parseCorrectionsArgs, runCorrections } from "./corrections.ts";
import { parseQueuesArgs, QUEUES_USAGE, runQueues } from "./queues.ts";
import { parseRedeliverArgs, REDELIVER_USAGE, runRedeliver } from "./redeliver.ts";
import { parseReplayArgs, REPLAY_USAGE, runReplay } from "./replay.ts";
import { parseSweepArgs, runSweep, USAGE as SWEEP_USAGE } from "./sweep.ts";

export const USAGE = [
  SWEEP_USAGE,
  QUEUES_USAGE,
  REPLAY_USAGE,
  REDELIVER_USAGE,
  BACKFILL_USAGE,
  CORRECTIONS_USAGE,
].join("\n\n");

/** Parse a command's arguments, then run it. Exit code 2 for bad arguments, 1 for a failed run. */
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

/** `pnpm ops <command>`: returns the process exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === "sweep") return command(rest, parseSweepArgs, runSweep);
  if (name === "queues") return command(rest, parseQueuesArgs, runQueues);
  if (name === "replay") return command(rest, parseReplayArgs, runReplay);
  if (name === "redeliver") return command(rest, parseRedeliverArgs, runRedeliver);
  if (name === "backfill") return command(rest, parseBackfillArgs, runBackfill);
  if (name === "corrections") return command(rest, parseCorrectionsArgs, runCorrections);
  console.error(`ops: unknown command ${name ?? "(none)"}\n\n${USAGE}`);
  return 2;
}

import { parseArgs } from "node:util";
import { type BackfillItem, backfill } from "@repo/delivery";
import { ensureQueues } from "@repo/queue";
import { withOpsDb } from "./db.ts";
import { parseSince } from "./replay.ts";

export const BACKFILL_USAGE = `usage: pnpm ops backfill --since <time> [--portal <id>] [--apply]

  backfill       make the conversion jobs that should exist and don't: stored stage changes with no event
                 and no job, and recorded events with no ledger row for a destination. --since takes an ISO
                 8601 time with a zone or an age (30m, 6h, 7d). Dry run unless --apply. Running it twice
                 makes nothing twice.`;

export interface BackfillArgs {
  since: Date;
  portalId?: bigint;
  apply: boolean;
}

export function parseBackfillArgs(argv: readonly string[]): BackfillArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      since: { type: "string" },
      portal: { type: "string" },
      apply: { type: "boolean" },
    },
    strict: true,
  });
  if (!values.since) throw new Error(`--since is required\n\n${BACKFILL_USAGE}`);
  if (values.portal !== undefined && !/^[1-9]\d*$/.test(values.portal)) {
    throw new Error(`--portal must be a portal ID\n\n${BACKFILL_USAGE}`);
  }
  return {
    since: parseSince(values.since),
    ...(values.portal ? { portalId: BigInt(values.portal) } : {}),
    apply: values.apply ?? false,
  };
}

export function formatBackfill(items: readonly BackfillItem[], apply: boolean): string {
  const lines = items.map((item) =>
    [
      `${item.action.replace("_", " ")}  ${item.queue}  ${item.source} ${item.sourceId}  job ${item.jobId}`,
      ...(item.why ? [item.why] : []),
    ].join("  "),
  );
  const count = (action: BackfillItem["action"]) => items.filter((i) => i.action === action).length;
  lines.push(
    apply
      ? `${count("sent")} sent, ${count("skip")} skipped`
      : `${count("would_send")} to send, ${count("skip")} skipped (dry run: nothing changed; --apply sends)`,
  );
  return lines.join("\n");
}

export async function runBackfill(args: BackfillArgs): Promise<boolean> {
  return withOpsDb(async (boss, prisma) => {
    if (args.apply) await ensureQueues(boss);
    console.log(`backfill since ${args.since.toISOString()}`);
    console.log(formatBackfill(await backfill(prisma, boss, args), args.apply));
  });
}

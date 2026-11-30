import { parseArgs } from "node:util";
import { redactText } from "@repo/core";
import { APP_QUEUES, planReplay, type ReplayItem, replayDeadLettered } from "@repo/queue";
import { withOpsBoss } from "./boss.ts";

export const REPLAY_USAGE = `usage: pnpm ops replay --queue <name> --since <time> [--dry-run]

  replay         put a queue's dead-lettered and failed jobs back, oldest first. --since takes an ISO 8601
                 time with a zone (2026-11-29T08:00:00Z) or an age (30m, 6h, 7d), and selects by when the job
                 was dead-lettered. A job still on the queue is retried in place (same id and creation time,
                 one more attempt). A released one is sent again under its original id (new creation time,
                 full retries). --dry-run lists what would happen and changes nothing.`;

const AGE_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function parseSince(value: string, now: Date = new Date()): Date {
  const age = /^(\d+)([mhd])$/.exec(value);
  if (age) return new Date(now.getTime() - Number(age[1]) * AGE_MS[age[2] as keyof typeof AGE_MS]);
  // A zone is required: without one the same command means different times on a laptop and on Actions.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  throw new Error(
    `--since: not an ISO 8601 time with a zone, or an age like 30m, 6h, 7d: ${value}`,
  );
}

export interface ReplayArgs {
  queue: string;
  since: Date;
  dryRun: boolean;
}

export function parseReplayArgs(argv: readonly string[]): ReplayArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      queue: { type: "string" },
      since: { type: "string" },
      "dry-run": { type: "boolean" },
    },
    strict: true,
  });
  const names = APP_QUEUES.map((queue) => queue.name);
  if (!values.queue || !names.includes(values.queue)) {
    throw new Error(`--queue must be one of ${names.join(", ")}\n\n${REPLAY_USAGE}`);
  }
  if (!values.since) throw new Error(`--since is required\n\n${REPLAY_USAGE}`);
  return {
    queue: values.queue,
    since: parseSince(values.since),
    dryRun: values["dry-run"] ?? false,
  };
}

export function formatReplayItem(item: ReplayItem, dryRun: boolean): string {
  const verb = {
    retry_in_place: dryRun ? "would retry in place" : "retried in place",
    resend: dryRun ? "would resend" : "resent",
    skip: "skipped",
  }[item.action];
  return [
    `${verb}  job ${item.jobId}  contact ${item.key ?? "-"}`,
    `created ${item.originalCreatedOn.toISOString()}  failed ${item.failedAt.toISOString()}`,
    ...(item.reason ? [item.reason] : []),
  ].join("  ");
}

export async function runReplay({ queue, since, dryRun }: ReplayArgs): Promise<boolean> {
  return withOpsBoss(async (boss) => {
    const items = dryRun
      ? await planReplay(boss, queue, { since })
      : await replayDeadLettered(boss, queue, { since });
    console.log(
      `replay ${queue} since ${since.toISOString()}${dryRun ? " (dry run: nothing changes)" : ""}`,
    );
    for (const item of items) console.log(redactText(formatReplayItem(item, dryRun)));
    const skipped = items.filter((item) => item.action === "skip").length;
    console.log(
      `${items.length - skipped} ${dryRun ? "to replay" : "replayed"}, ${skipped} skipped`,
    );
  });
}

import { parseArgs } from "node:util";
import { inspectQueues, JOB_STATES, type QueuesReport } from "@repo/queue";
import { withOpsBoss } from "./boss.ts";

export const QUEUES_USAGE = `usage: pnpm ops queues [--json]

  queues         per queue: jobs by state, the oldest waiting job's age, the dead-letter queue's size and
                 the blocked contacts, then "healthy: yes|no". Read-only.`;

export function parseQueuesArgs(argv: readonly string[]): { json: boolean } {
  const { values } = parseArgs({
    args: [...argv],
    options: { json: { type: "boolean" } },
    strict: true,
  });
  return { json: values.json ?? false };
}

export function formatAge(seconds: number | null): string {
  if (seconds === null) return "-";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 48) return `${hours}h${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

function table(rows: readonly string[][]): string {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0))) ?? [];
  return rows
    .map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export function formatQueuesReport(report: QueuesReport): string {
  const rows = [
    ["queue", ...JOB_STATES, "oldest waiting", "dlq", "blocked", "on dead-letter", "status"],
    ...report.queues.map((queue) => [
      queue.queue,
      ...JOB_STATES.map((state) => String(queue.states[state])),
      formatAge(queue.oldestWaitingSeconds),
      String(queue.deadLetterSize),
      String(queue.blocked.length),
      queue.onDeadLetter,
      queue.problems.length === 0 ? "ok" : "ATTENTION",
    ]),
  ];
  const lines = [table(rows)];
  for (const queue of report.queues) {
    for (const problem of queue.problems) lines.push(`! ${queue.queue}: ${problem}`);
    for (const blocked of queue.blocked) {
      lines.push(
        `! ${queue.queue}: contact ${blocked.key} is held by job ${blocked.jobId}, failed ${blocked.failedAt?.toISOString() ?? "?"}`,
      );
    }
  }
  if (report.other.length > 0)
    lines.push(`other queues (not the app's): ${report.other.join(", ")}`);
  lines.push(`healthy: ${report.healthy ? "yes" : "no"}`);
  return lines.join("\n");
}

export async function runQueues({ json }: { json: boolean }): Promise<boolean> {
  return withOpsBoss(async (boss) => {
    const report = await inspectQueues(boss);
    console.log(json ? JSON.stringify(report, null, 2) : formatQueuesReport(report));
  });
}

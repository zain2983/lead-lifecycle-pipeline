import { parseArgs } from "node:util";
import { loadEnv, logLine } from "@repo/core";
import { loadRootEnvFile } from "@repo/core/dotenv";
import { createPrismaClient, type PrismaClient } from "@repo/db";
import { inspectQueues, type PgBoss } from "@repo/queue";
import { type Alert, type Delivery, queueAlerts, sendSlack } from "@repo/reconciliation";
import { withOpsBoss } from "./boss.ts";

export const ALERTS_USAGE = `usage: pnpm ops alerts

  alerts         compare the dead-letter queues with the last check, report contacts held too long, and send
                 both to Slack when SLACK_WEBHOOK_URL is set (otherwise print them). The sweeper workflow
                 runs it after each sweep.`;

export function parseAlertsArgs(argv: readonly string[]): Record<string, never> {
  parseArgs({ args: [...argv], options: {}, strict: true });
  return {};
}

/** The Heartbeat row that remembers the dead-letter sizes between checks. */
const SOURCE = "alerts";

export async function checkQueues(input: {
  prisma: PrismaClient;
  boss: PgBoss;
  slackUrl?: string;
  schema?: string;
}): Promise<{ alerts: Alert[]; slack: Delivery }> {
  const { prisma, boss } = input;
  const report = await inspectQueues(boss, { schema: input.schema });
  const last = await prisma.heartbeat.findFirst({
    where: { source: SOURCE },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const previous = last?.detail
    ? ((JSON.parse(last.detail) as { deadLetters?: Record<string, number> }).deadLetters ?? {})
    : {};
  const states = report.queues.map((q) => {
    const held = q.blocked.map((b) =>
      b.failedAt ? Math.round((Date.now() - b.failedAt.getTime()) / 1000) : null,
    );
    return {
      queue: q.queue,
      deadLetterSize: q.deadLetterSize,
      blocked: q.blocked.length,
      blockedSeconds:
        held.includes(null) || held.length === 0 ? null : Math.max(...(held as number[])),
    };
  });
  const alerts = queueAlerts(states, previous);
  const slack = await sendSlack(input.slackUrl, alerts, "queues");
  // Remember the sizes only once the growth has been said, or can't be sent anywhere: otherwise the next
  // check would stay silent about it.
  if (slack.outcome !== "failed" && slack.outcome !== "unknown") {
    await prisma.heartbeat.create({
      data: {
        source: SOURCE,
        detail: JSON.stringify({
          deadLetters: Object.fromEntries(states.map((s) => [s.queue, s.deadLetterSize])),
        }),
      },
    });
  }
  return { alerts, slack };
}

export async function runAlerts(): Promise<boolean> {
  loadRootEnvFile();
  const env = loadEnv(["database", "alerts"]);
  const prisma = createPrismaClient(env.DATABASE_URL);
  let ok = true;
  try {
    ok = await withOpsBoss(async (boss) => {
      const { alerts, slack } = await checkQueues({
        prisma,
        boss,
        slackUrl: env.SLACK_WEBHOOK_URL,
      });
      console.log(logLine({ alerts, slack }));
      if (slack.outcome === "failed" || slack.outcome === "unknown") {
        throw new Error(`the Slack message ${slack.outcome}`);
      }
    });
  } finally {
    await prisma.$disconnect();
  }
  return ok;
}

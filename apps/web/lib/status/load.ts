import type { PrismaClient } from "@repo/db";
import { APP_QUEUES } from "@repo/queue";

/**
 * What the public status page may show: counts, dates, and values from this project's own fixed lists
 * (stages, outcomes, queue names). No query here selects a column that can hold something a person typed,
 * a name, an email, a phone number, a record ID or a platform's message. test/status.test.ts holds that.
 */

const DAY = 86_400_000;

export interface Count {
  today: number;
  week: number;
}

export interface StageCounts {
  stage: string;
  /** How a record is dated for this stage's two windows. */
  dated: string;
  outcomes: ({ outcome: string } & Count)[];
}

export interface QueueDepth {
  queue: string;
  waiting: number;
  active: number;
  deadLettered: number;
}

export interface ReconciliationHeadline {
  clickDateFrom: string;
  clickDateTo: string;
  timeZone: string;
  ruleVersion: string;
  status: string;
  /** Null while a run is unfinished or after it failed: unknown, not zero. */
  unexplainedGap: number | null;
  startedAt: Date;
  completedAt: Date | null;
  /** Conversion events × destination at the "released for sending?" step. */
  released: { destination: string; passed: number; excluded: number; lost: number }[];
}

export interface Status {
  generatedAt: Date;
  today: string;
  weekFrom: string;
  /** The database holds traffic made by the simulator, whose platform answers come from fakes. */
  simulated: boolean;
  stages: StageCounts[];
  /** Null: no run has been stored. */
  reconciliation: ReconciliationHeadline | null;
  /** Null: the queue tables could not be read. */
  queues: QueueDepth[] | null;
}

/** The simulator's sites (apps/worker/src/scenario/world.ts). */
export const SIMULATED_SITE_PREFIX = "drill-";

type Grouped = { outcome: string; n: number }[];

function merge(today: Grouped, week: Grouped): StageCounts["outcomes"] {
  const found = new Map<string, Count>();
  for (const { outcome, n } of week) found.set(outcome, { today: 0, week: n });
  for (const { outcome, n } of today) {
    const row = found.get(outcome) ?? { today: 0, week: 0 };
    found.set(outcome, { ...row, today: row.today + n });
  }
  return [...found]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([outcome, count]) => ({ outcome, ...count }));
}

async function stages(prisma: PrismaClient, dayStart: Date, weekStart: Date, now: Date) {
  const stage = async (
    name: string,
    dated: string,
    count: (range: { gte: Date; lte: Date }) => Promise<Grouped>,
  ): Promise<StageCounts> => {
    const today = await count({ gte: dayStart, lte: now });
    const week = await count({ gte: weekStart, lte: now });
    return { stage: name, dated, outcomes: merge(today, week) };
  };
  // One query at a time: the web app's pool has two connections, and the lead form shares it.
  return [
    await stage("Visits stored", "first seen", async (firstSeenAt) => [
      {
        outcome: "visit",
        n: await prisma.attributionSession.count({ where: { firstSeenAt } }),
      },
    ]),
    await stage("Leads", "submitted", async (submittedAt) =>
      (
        await prisma.lead.groupBy({
          by: ["source"],
          where: { submittedAt },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: r.source, n: r._count._all })),
    ),
    await stage("Triage result on the lead", "lead submitted", async (submittedAt) =>
      (
        await prisma.lead.groupBy({
          by: ["triageDisposition"],
          where: { submittedAt },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: r.triageDisposition ?? "none_yet", n: r._count._all })),
    ),
    await stage("Agent runs", "created", async (createdAt) =>
      (
        await prisma.agentRun.groupBy({
          by: ["status"],
          // The lead pipeline's page: ticket runs (ADR 0019) are not part of it.
          where: { createdAt, subjectType: "lead" },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: r.status, n: r._count._all })),
    ),
    await stage("Approvals", "created", async (createdAt) =>
      (
        await prisma.approval.groupBy({
          by: ["decision"],
          where: { createdAt, agentRun: { subjectType: "lead" } },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: r.decision ?? "waiting", n: r._count._all })),
    ),
    await stage("Conversion events", "happened", async (eventTime) =>
      (
        await prisma.conversionEvent.groupBy({
          by: ["action"],
          where: { eventTime },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: r.action, n: r._count._all })),
    ),
    await stage("Delivery state, per platform", "conversion happened", async (eventTime) =>
      (
        await prisma.deliveryStatus.groupBy({
          by: ["destination", "state"],
          where: { conversionEvent: { eventTime } },
          _count: { _all: true },
        })
      ).map((r) => ({ outcome: `${r.destination}: ${r.state}`, n: r._count._all })),
    ),
  ];
}

async function reconciliation(prisma: PrismaClient): Promise<ReconciliationHeadline | null> {
  const run = await prisma.reconciliationRun.findFirst({ orderBy: { startedAt: "desc" } });
  if (!run) return null;
  const rows = await prisma.reconciliationRow.groupBy({
    by: ["destination", "bucket"],
    where: { runId: run.id, hop: "conversion_events" },
    _sum: { count: true },
  });
  const destinations = [...new Set(rows.map((r) => r.destination))].sort();
  const sum = (destination: string, bucket: string) =>
    rows.find((r) => r.destination === destination && r.bucket === bucket)?._sum.count ?? 0;
  const day = (value: Date) => value.toISOString().slice(0, 10);
  return {
    clickDateFrom: day(run.clickDateFrom),
    clickDateTo: day(run.clickDateTo),
    timeZone: run.timeZone,
    ruleVersion: run.ruleVersion,
    status: run.status,
    unexplainedGap: run.status === "completed" ? run.unexplainedGap : null,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    released: destinations.map((destination) => ({
      destination,
      passed: sum(destination, "passed"),
      excluded: sum(destination, "excluded_by_policy"),
      lost: sum(destination, "lost_or_pending"),
    })),
  };
}

/** Jobs now, per app queue. */
async function queueDepth(prisma: PrismaClient): Promise<QueueDepth[]> {
  const names = APP_QUEUES.flatMap((q) => [q.name, q.options.deadLetter as string]);
  const rows = await prisma.$queryRaw<{ name: string; state: string; jobs: number }[]>`
    SELECT name, state::text AS state, count(*)::int AS jobs
      FROM pgboss.job WHERE name = ANY(${names}) GROUP BY name, state`;
  const jobs = (name: string, states?: string[]) =>
    rows
      .filter((r) => r.name === name && (!states || states.includes(r.state)))
      .reduce((n, r) => n + r.jobs, 0);
  return APP_QUEUES.map((q) => ({
    queue: q.name,
    waiting: jobs(q.name, ["created", "retry"]),
    active: jobs(q.name, ["active"]),
    deadLettered: jobs(q.options.deadLetter as string),
  }));
}

export async function loadStatus(
  prisma: PrismaClient,
  options: { now?: Date; onQueueError?: (error: unknown) => void } = {},
): Promise<Status> {
  const now = options.now ?? new Date();
  const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const weekStart = new Date(dayStart.getTime() - 6 * DAY);
  return {
    generatedAt: now,
    today: dayStart.toISOString().slice(0, 10),
    weekFrom: weekStart.toISOString().slice(0, 10),
    simulated:
      (await prisma.site.findFirst({
        where: { key: { startsWith: SIMULATED_SITE_PREFIX } },
        select: { id: true },
      })) !== null,
    stages: await stages(prisma, dayStart, weekStart, now),
    reconciliation: await reconciliation(prisma),
    queues: await queueDepth(prisma).catch((error: unknown) => {
      options.onQueueError?.(error);
      return null;
    }),
  };
}

import { AD_DESTINATIONS, ROUTING_RULE_VERSION } from "@repo/core";
import type { PrismaClient } from "@repo/db";
import {
  type Classified,
  type ClassifyOptions,
  classify,
  type Placement,
  type Unexplained,
} from "./classify.ts";
import { dateInZone, isDate, isImmature } from "./dates.ts";
import { type Facts, inChunks, loadFacts, type Scope } from "./facts.ts";
import { type MatchCoverage, matchCoverage, type StageLag, stageLags } from "./quality.ts";
import {
  CONVERSION_LAG_DAYS,
  HOP_LAG_DAYS,
  HOPS,
  type Hop,
  RECONCILIATION_RULE_VERSION,
} from "./rules.ts";

/** One reconciliation of a range of click dates (PLAN Phase 13.1). */
export interface ReconcileOptions {
  /** Click dates, inclusive, as `YYYY-MM-DD`. */
  from: string;
  to: string;
  timeZone?: string;
  now?: Date;
  scope?: Scope;
  pgBossSchema?: string;
  showedStageIds?: ReadonlyMap<string, string>;
  /** Salesforce's stage mapping settings, where it is set up. */
  salesforce?: ClassifyOptions["salesforce"];
  /** GoHighLevel's, likewise. */
  gohighlevel?: ClassifyOptions["gohighlevel"];
  /** False: count and report, store nothing. */
  write?: boolean;
}

export type ReportRow = Omit<Placement, "recordId"> & { count: number; immature: boolean };

export interface Report {
  runId: string | null;
  from: string;
  to: string;
  timeZone: string;
  generatedAt: Date;
  ruleVersions: { reconciliation: string; routing: string };
  rows: ReportRow[];
  unexplained: Unexplained[];
  /** Records counted by the database that no hop looked at. Always 0 unless the code has a bug. */
  unaccounted: Partial<Record<Hop, number>>;
  /** Unexplained records plus unaccounted ones. The target is 0. */
  unexplainedGap: number;
  coverage: MatchCoverage[];
  lags: StageLag[];
  agentRuns: { leads: number; withoutAgentRun: number; withoutRunButWithContact: number };
  /** The platforms' own answers, in their words. */
  platformStatuses: { destination: string; status: string; count: number }[];
  corrections: { status: string; count: number }[];
  jobsAvailable: boolean;
}

/** Database count minus records looked at, per hop, before any date filter. */
export function unaccountedRecords(facts: Facts, result: Classified) {
  const eventIds = new Set(facts.events.map((e) => e.id));
  const looked = (hop: Hop, only?: (id: string) => boolean) =>
    new Set(
      [...result.placements, ...result.unexplained]
        .filter((p) => p.hop === hop && (!only || only(p.recordId)))
        .map((p) => `${p.recordId}|${p.destination}`),
    ).size;
  const gaps: [Hop, number][] = [
    ["sessions", facts.counts.sessions - looked("sessions")],
    ["leads", facts.counts.leads - looked("leads")],
    [
      "stage_events",
      facts.counts.changes +
        facts.counts.salesforce +
        facts.counts.gohighlevel -
        looked("stage_events"),
    ],
    [
      "conversion_events",
      facts.counts.events * AD_DESTINATIONS.length -
        looked("conversion_events", (id) => eventIds.has(id)),
    ],
  ];
  return Object.fromEntries(gaps.filter(([, n]) => n !== 0)) as Partial<Record<Hop, number>>;
}

export function aggregate(
  placements: readonly Placement[],
  options: { now: Date; timeZone: string },
): ReportRow[] {
  const rows = new Map<string, ReportRow & { rules: Set<string> }>();
  for (const { recordId: _, ...p } of placements) {
    const key = [
      p.clickDate,
      p.action,
      p.destination,
      HOPS.indexOf(p.hop),
      p.bucket,
      p.reason,
    ].join("|");
    let row = rows.get(key);
    if (!row) {
      const lag = Math.max(CONVERSION_LAG_DAYS[p.action] ?? 1, HOP_LAG_DAYS[p.hop] ?? 0);
      row = {
        ...p,
        count: 0,
        immature: isImmature(p.clickDate, lag, options.now, options.timeZone),
        rules: new Set(),
      };
      rows.set(key, row);
    }
    row.count++;
    if (p.ruleVersion) row.rules.add(p.ruleVersion);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, { rules, ...row }]) => ({
      ...row,
      ruleVersion: rules.size > 0 ? [...rules].sort().join(",") : null,
    }));
}

function platformStatuses(facts: Facts["events"]) {
  const tally = new Map<string, number>();
  for (const event of facts) {
    for (const destination of AD_DESTINATIONS) {
      const check = event.deliveryChecks.filter((c) => c.destination === destination).at(-1);
      const send = event.deliveryAttempts
        .filter((a) => a.destination === destination && a.mode !== "validate_only")
        .at(-1);
      if (!send) continue;
      const received = (send.response as { events_received?: unknown } | null)?.events_received;
      const status = check
        ? (check.requestStatus ?? `no status word (HTTP ${check.httpStatus ?? "none"})`)
        : send.httpStatus === null
          ? "no answer"
          : typeof received === "number"
            ? `HTTP ${send.httpStatus}, events_received ${received}`
            : `HTTP ${send.httpStatus}${send.platformRequestId ? ", request accepted" : ""}`;
      const key = `${destination}|${status}`;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
  }
  return [...tally]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, count]) => {
      const [destination = "", status = ""] = key.split("|");
      return { destination, status, count };
    });
}

export async function reconcile(prisma: PrismaClient, options: ReconcileOptions): Promise<Report> {
  const { from, to, timeZone = "UTC", write = true } = options;
  const now = options.now ?? new Date();
  if (!isDate(from) || !isDate(to) || to < from) {
    throw new RangeError(`bad click date range ${from} to ${to}`);
  }
  const run = write
    ? await prisma.reconciliationRun.create({
        data: {
          clickDateFrom: new Date(`${from}T00:00:00Z`),
          clickDateTo: new Date(`${to}T00:00:00Z`),
          timeZone,
          ruleVersion: RECONCILIATION_RULE_VERSION,
        },
      })
    : null;
  try {
    const facts = await loadFacts(prisma, {
      from,
      to,
      scope: options.scope,
      pgBossSchema: options.pgBossSchema,
    });
    const result = classify(facts, {
      timeZone,
      now,
      showedStageIds: options.showedStageIds,
      salesforce: options.salesforce,
      gohighlevel: options.gohighlevel,
    });
    const unaccounted = unaccountedRecords(facts, result);
    const inRange = (date: string) => date >= from && date <= to;
    const rows = aggregate(
      result.placements.filter((p) => inRange(p.clickDate)),
      { now, timeZone },
    );
    const unexplained = result.unexplained.filter((u) => inRange(u.clickDate));
    const unexplainedGap =
      unexplained.length + Object.values(unaccounted).reduce((sum, n) => sum + Math.abs(n), 0);

    const leads = new Map(facts.leads.map((l) => [l.id, l]));
    const leadsInRange = facts.leads.filter((l) =>
      inRange(dateInZone(l.clickAt ?? l.submittedAt, timeZone)),
    );
    const ids = new Set(
      result.placements.filter((p) => inRange(p.clickDate)).map((p) => p.recordId),
    );
    const events = facts.events.filter((e) => ids.has(e.id));
    const corrections = new Map<string, number>();
    const grouped = await inChunks(
      events.map((e) => e.id),
      async (chunk) =>
        prisma.correctionItem.groupBy({
          by: ["status"],
          where: { conversionEventId: { in: chunk } },
          _count: { _all: true },
          orderBy: { status: "asc" },
        }),
    );
    for (const { status, _count } of grouped) {
      corrections.set(status, (corrections.get(status) ?? 0) + _count._all);
    }
    const report: Report = {
      runId: run?.id ?? null,
      from,
      to,
      timeZone,
      generatedAt: now,
      ruleVersions: { reconciliation: RECONCILIATION_RULE_VERSION, routing: ROUTING_RULE_VERSION },
      rows,
      unexplained,
      unaccounted,
      unexplainedGap,
      coverage: matchCoverage(events),
      lags: stageLags(events, leads),
      agentRuns: {
        leads: leadsInRange.length,
        withoutAgentRun: leadsInRange.filter((l) => l.agentRuns === 0).length,
        withoutRunButWithContact: leadsInRange.filter(
          (l) => l.agentRuns === 0 && l.contactId !== null,
        ).length,
      },
      platformStatuses: platformStatuses(events),
      corrections: [...corrections]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([status, count]) => ({ status, count })),
      jobsAvailable: facts.jobsAvailable,
    };
    if (run) {
      await prisma.$transaction([
        prisma.reconciliationRow.createMany({
          data: rows.map((row) => ({
            runId: run.id,
            clickDate: new Date(`${row.clickDate}T00:00:00Z`),
            action: row.action,
            destination: row.destination,
            hop: row.hop,
            bucket: row.bucket,
            reason: row.reason,
            ruleVersion: row.ruleVersion,
            count: row.count,
            immature: row.immature,
          })),
        }),
        prisma.reconciliationRun.update({
          where: { id: run.id },
          data: { status: "completed", unexplainedGap, completedAt: new Date() },
        }),
      ]);
    }
    return report;
  } catch (error) {
    if (run) {
      await prisma.reconciliationRun
        .update({ where: { id: run.id }, data: { status: "failed", completedAt: new Date() } })
        .catch(() => {});
    }
    throw error;
  }
}

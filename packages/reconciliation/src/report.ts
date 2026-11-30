import {
  type Bucket,
  CORRECTION_STATUS_PLAIN,
  HOP_QUESTIONS,
  HOPS,
  type Hop,
  reasonInfo,
} from "./rules.ts";
import type { Report, ReportRow } from "./run.ts";

/** The report as Markdown, in plain English. Counts and record IDs only: no personal data. */
export interface HopTotal {
  hop: Hop;
  destination: string;
  total: number;
  passed: number;
  excluded: number;
  lost: number;
  unexplained: number;
}

const sum = (rows: readonly ReportRow[], bucket?: Bucket) =>
  rows.reduce((n, r) => n + (!bucket || r.bucket === bucket ? r.count : 0), 0);

export function hopTotals(report: Pick<Report, "rows" | "unexplained">): HopTotal[] {
  return HOPS.flatMap((hop) => {
    const destinations = [
      ...new Set(
        [...report.rows, ...report.unexplained]
          .filter((r) => r.hop === hop)
          .map((r) => r.destination),
      ),
    ].sort();
    return destinations.map((destination) => {
      const rows = report.rows.filter((r) => r.hop === hop && r.destination === destination);
      const unexplained = report.unexplained.filter(
        (u) => u.hop === hop && u.destination === destination,
      ).length;
      return {
        hop,
        destination,
        total: sum(rows) + unexplained,
        passed: sum(rows, "passed"),
        excluded: sum(rows, "excluded_by_policy"),
        lost: sum(rows, "lost_or_pending"),
        unexplained,
      };
    });
  });
}

export interface GapTotal {
  hop: Hop;
  destination: string;
  bucket: Bucket;
  reason: string;
  ruleVersion: string | null;
  count: number;
}

export function gapTotals(rows: readonly ReportRow[]): GapTotal[] {
  const totals = new Map<string, GapTotal>();
  for (const row of rows) {
    if (row.bucket === "passed") continue;
    const key = [row.bucket, HOPS.indexOf(row.hop), row.destination, row.reason].join("|");
    const found = totals.get(key);
    if (found) found.count += row.count;
    else {
      const { hop, destination, bucket, reason, ruleVersion, count } = row;
      totals.set(key, { hop, destination, bucket, reason, ruleVersion, count });
    }
  }
  return [...totals].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, total]) => total);
}

/** Per action, the click dates whose counts may still rise. */
export function immatureDays(rows: readonly ReportRow[]) {
  const dates = new Map<string, Set<string>>();
  for (const row of rows.filter((r) => r.immature)) {
    const found = dates.get(row.action) ?? new Set<string>();
    dates.set(row.action, found.add(row.clickDate));
  }
  return [...dates]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([action, found]) => {
      const sorted = [...found].sort();
      return { action, days: sorted.length, from: sorted[0] ?? "", to: sorted.at(-1) ?? "" };
    });
}

const table = (head: readonly string[], body: readonly (string | number)[][]) =>
  body.length === 0
    ? "None."
    : [head, head.map(() => "---"), ...body].map((r) => `| ${r.join(" | ")} |`).join("\n");

const share = (n: number, of: number) => (of === 0 ? "-" : `${Math.round((n / of) * 100)}%`);

const days = (hours: number | null) =>
  hours === null ? "-" : hours < 48 ? `${hours} h` : `${Math.round(hours / 2.4) / 10} d`;

export function formatReport(report: Report, options: { byDate?: boolean } = {}): string {
  const gaps = gapTotals(report.rows);
  const gapTable = (bucket: Bucket) =>
    table(
      bucket === "excluded_by_policy"
        ? ["Hop", "Destination", "Count", "Reason", "Rule", "In plain words"]
        : ["Hop", "Destination", "Count", "Reason", "In plain words", "What to do"],
      gaps
        .filter((g) => g.bucket === bucket)
        .map((g) => {
          const info = reasonInfo(g.reason);
          return bucket === "excluded_by_policy"
            ? [g.hop, g.destination, g.count, g.reason, g.ruleVersion ?? "-", info.plain]
            : [g.hop, g.destination, g.count, g.reason, info.plain, info.todo];
        }),
    );
  const immature = immatureDays(report.rows);
  const lines = [
    `# Reconciliation, click dates ${report.from} to ${report.to} (${report.timeZone})`,
    "",
    `**Unexplained gap: ${report.unexplainedGap}**`,
    "",
    `Run ${report.runId ?? "(not stored)"}, made ${report.generatedAt.toISOString()}. Counting rules ` +
      `${report.ruleVersions.reconciliation}, routing rules ${report.ruleVersions.routing}.`,
    ...(report.jobsAvailable
      ? []
      : ["", "**No queue tables found: nothing waiting in a queue can be explained.**"]),
    "",
    "## Hop by hop",
    "",
    "Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained",
    "= total.",
    "",
    table(
      [
        "Hop",
        "Destination",
        "Counted",
        "Total",
        "Passed",
        "Excluded",
        "Lost or pending",
        "Unexplained",
      ],
      hopTotals(report).map((t) => [
        t.hop,
        t.destination,
        `${HOP_QUESTIONS[t.hop].unit}: ${HOP_QUESTIONS[t.hop].passed}?`,
        t.total,
        t.passed,
        t.excluded,
        t.lost,
        t.unexplained,
      ]),
    ),
    "",
    "## Excluded by policy",
    "",
    gapTable("excluded_by_policy"),
    "",
    "## Lost or pending",
    "",
    gapTable("lost_or_pending"),
    "",
    "## Unexplained",
    "",
    table(
      ["Hop", "Click date", "Destination", "Record", "What is wrong"],
      report.unexplained
        .slice(0, 50)
        .map((u) => [u.hop, u.clickDate, u.destination, u.recordId, u.why]),
    ),
    ...(report.unexplained.length > 50 ? [`(${report.unexplained.length - 50} more)`] : []),
    ...Object.entries(report.unaccounted).map(
      ([hop, n]) => `\nCounting error at ${hop}: ${n} records not looked at.`,
    ),
    "",
    "## Immature days",
    "",
    immature.length === 0
      ? "None: every day is older than its conversion lag."
      : "A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.",
    "",
    ...(immature.length === 0
      ? []
      : [
          table(
            ["Action", "Immature click dates", "From", "To"],
            immature.map((i) => [i.action, i.days, i.from, i.to]),
          ),
          "",
        ]),
    "## Match quality, as sent",
    "",
    "Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,",
    "and never to Google (routing-1).",
    "",
    table(
      [
        "Destination",
        "Conversions",
        "Sent",
        "Own click ID",
        "fbc",
        "fbp",
        "Email",
        "Phone",
        "Email or phone",
      ],
      report.coverage.map((c) => [
        c.destination,
        c.conversions,
        c.sent,
        share(c.withClickId, c.sent),
        share(c.withFbc, c.sent),
        share(c.withFbp, c.sent),
        share(c.withEmail, c.sent),
        share(c.withPhone, c.sent),
        share(c.withEmailOrPhone, c.sent),
      ]),
    ),
    "",
    "## Lag by stage (median / 90th percentile)",
    "",
    table(
      ["Action", "Conversions", "Click to stage", "Lead to stage", "Stage to first send"],
      report.lags.map((l) => [
        l.action,
        l.conversions,
        ...[l.clickToStage, l.leadToStage, l.stageToSend].map(
          (s) => `${days(s.medianHours)} / ${days(s.p90Hours)} (n=${s.count})`,
        ),
      ]),
    ),
    "",
    "## Platform status, in the platform's own words",
    "",
    "Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.",
    "",
    table(
      ["Destination", "Latest answer", "Count"],
      report.platformStatuses.map((p) => [p.destination, p.status, p.count]),
    ),
    "",
    "## Agent runs and corrections",
    "",
    `Leads: ${report.agentRuns.leads}. Without any agent run: ${report.agentRuns.withoutAgentRun} ` +
      `(${report.agentRuns.withoutRunButWithContact} of them have a HubSpot contact).`,
    "",
    report.corrections.length === 0
      ? "Corrections: none recorded for these conversions."
      : table(
          ["Correction status", "Count", "In plain words"],
          report.corrections.map((c) => [
            c.status,
            c.count,
            CORRECTION_STATUS_PLAIN[c.status] ?? "a status this report has no description for",
          ]),
        ),
  ];
  if (options.byDate) {
    lines.push(
      "",
      "## By click date, action and destination",
      "",
      table(
        ["Click date", "Action", "Destination", "Hop", "Bucket", "Reason", "Count", "Immature"],
        report.rows.map((r) => [
          r.clickDate,
          r.action,
          r.destination,
          r.hop,
          r.bucket,
          r.reason || "-",
          r.count,
          r.immature ? "yes" : "",
        ]),
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

import type { Sizes } from "./measure.ts";
import type { LoadResult } from "./run.ts";

/** One run's numbers as Markdown, exactly as measured. */
export const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const rate = (units: number, seconds: number) =>
  seconds > 0 ? Math.round(units / seconds).toString() : "n/a";

function table(head: string[], rows: (string | number | null)[][]): string {
  if (rows.length === 0) return "none\n";
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map((c) => c ?? "").join(" | ")} |`),
    "",
  ].join("\n");
}

function sizeTable(sizes: LoadResult["sizes"]): string {
  const of = (s: Sizes, name: string) => s.tables.find((t) => t.table === name);
  return table(
    ["Table", "Rows", "MB before", "MB after", "of it indexes", "MB after VACUUM FULL"],
    [
      ...sizes.after.tables
        .filter((t) => t.totalBytes > 100_000 || t.rows > 0)
        .map((t) => [
          t.table,
          t.rows,
          megabytes(of(sizes.before, t.table)?.totalBytes ?? 0),
          megabytes(t.totalBytes),
          megabytes(t.indexBytes),
          megabytes(of(sizes.compacted, t.table)?.totalBytes ?? 0),
        ]),
      [
        "**whole database**",
        "",
        megabytes(sizes.before.databaseBytes),
        megabytes(sizes.after.databaseBytes),
        "",
        megabytes(sizes.compacted.databaseBytes),
      ],
    ],
  );
}

export function formatRun(r: LoadResult): string {
  const faults = Object.entries(r.mock.faults).flatMap(([platform, kinds]) =>
    Object.entries(kinds).map(([kind, n]) => [platform, kind, n]),
  );
  const requests = Object.entries(r.mock.requests).flatMap(([platform, routes]) =>
    Object.entries(routes).map(([route, n]) => [platform, route, n]),
  );
  return [
    `# Load run, seed ${r.args.seed}`,
    "",
    "**Every platform here is a mock server on this machine. No number below is a HubSpot, Meta or Google",
    "response, and none says how fast those platforms are.**",
    "",
    `Started ${r.startedAt}, commit ${r.commit}, ${r.machine}.`,
    `\`pnpm scenario load --events ${r.args.events} --seed ${r.args.seed} --workers ${r.args.workers} --concurrency ${r.args.concurrency} --hubspot-budget ${r.args.hubspotBudget} --retry-after ${r.args.retryAfter}${r.args.faults ? "" : " --no-faults"}\``,
    `Total ${r.totalSeconds} s. Click dates ${r.window.from} to ${r.window.to}.`,
    "",
    "## Volume",
    "",
    table(
      ["", "Visits with a session", "Leads", "HubSpot changes", "Conversion events"],
      [
        ["planned", "", r.planned.leads, "", r.planned.conversions],
        ["recorded", r.actual.sessions, r.actual.leads, r.actual.changes, r.actual.conversions],
      ],
    ),
    `Visits simulated: ${r.planned.visits}.`,
    "",
    "## Throughput by stage",
    "",
    table(
      ["Stage", "Unit", "Count", "Seconds", "Per second", "Busy seconds", "Per busy second"],
      r.stages.map((s) => [
        s.name,
        s.unit,
        s.units,
        s.seconds,
        rate(s.units, s.seconds),
        s.busySeconds ?? "",
        s.busySeconds ? rate(s.units, s.busySeconds) : "",
      ]),
    ),
    `Time compression: ${r.released.retries} waits for a retry and ${r.released.followUps} follow-up delays were skipped.`,
    "",
    "## Jobs finished per minute (UTC)",
    "",
    table(
      ["Minute", "Queue", "Jobs"],
      r.perMinute.map((m) => [m.minute, m.queue, m.jobs]),
    ),
    "## Job time",
    "",
    table(
      ["Queue", "Kind", "State", "Jobs", "Retried", "Retries", "p50 ms", "p95 ms"],
      r.jobs.map((j) => [j.queue, j.kind, j.state, j.jobs, j.retried, j.retries, j.p50Ms, j.p95Ms]),
    ),
    "## Failed attempts, by queue and error class",
    "",
    table(
      ["Queue", "Error class or name", "Attempts"],
      Object.entries(r.workers.failures)
        .sort()
        .map(([key, n]) => [...key.split("|"), n]),
    ),
    "Their messages (digits replaced by N):",
    "",
    table(
      ["Message", "Times"],
      Object.entries(r.workers.messages)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 15)
        .map(([m, n]) => [m.replaceAll("|", "/").replaceAll("\n", " "), n]),
    ),
    "## Dead-letter queues",
    "",
    table(
      ["Queue", "Class", "Message", "Jobs"],
      r.deadLetters.map((d) => [d.queue, d.errorClass, d.message.replaceAll("|", "/"), d.jobs]),
    ),
    "Jobs held behind a failed job of the same key:",
    "",
    table(
      ["Queue", "Jobs"],
      r.held.map((h) => [h.queue, h.jobs]),
    ),
    "## Delivery ledger",
    "",
    table(
      ["Destination", "State", "Reason", "Rows"],
      r.deliveries.map((d) => [d.destination, d.state, d.reason, d.rows]),
    ),
    "Attempts:",
    "",
    table(
      ["Destination", "Mode", "Status", "Error class", "HTTP", "Attempts"],
      r.attempts.map((a) => [
        a.destination,
        a.mode,
        a.status,
        a.errorClass,
        a.httpStatus,
        a.attempts,
      ]),
    ),
    "## The mock servers",
    "",
    table(["Platform", "Route", "Requests"], requests),
    "Injected faults:",
    "",
    table(["Platform", "Fault", "Requests"], faults),
    "HubSpot pace, as the mock saw it (the harness's own writes not counted):",
    "",
    table(
      ["Measure", "Value"],
      [
        ["budget of each worker process (requests/ms)", r.args.hubspotBudget],
        ["worker processes", r.args.workers],
        ["requests", r.mock.hubspotPace.requests],
        ["requests per lead recorded", (r.mock.hubspotPace.requests / r.actual.leads).toFixed(2)],
        ["most requests in any 1 s", r.mock.hubspotPace.maxPer1s],
        ["most requests in any 10 s", r.mock.hubspotPace.maxPer10s],
        ["429 answers", r.mock.hubspotPace.rateLimitedAnswers],
        ["requests during an asked wait", r.mock.hubspotPace.duringAskedWait],
      ],
    ),
    "Contract violations (requests refused for their shape):",
    "",
    table(
      ["Platform", "Route", "Problem", "Times"],
      r.mock.violations.map((v) => [v.platform, v.route, v.problem, v.count]),
    ),
    table(
      ["Check", "Value"],
      [
        ["Meta rows `accepted` in the ledger", r.ledger.metaAccepted],
        ["distinct events the mock Meta stored", r.mock.meta.storedEvents],
        ["Meta events sent to the mock again", r.mock.meta.repeatedEvents],
        ["Google events with a request ID in the ledger", r.ledger.googleRequested],
        ["distinct transactions the mock Google took", r.mock.google.acceptedTransactions],
        ["Google transactions sent to the mock again", r.mock.google.repeatedTransactions],
        ["rows with two accepted attempts", r.ledger.sentTwice],
      ],
    ),
    "## Database size",
    "",
    sizeTable(r.sizes),
    "## Commands on the result",
    "",
    table(
      ["Command", "Exit", "Seconds", "Peak memory (MB)"],
      r.commands.map((c) => [c.command, c.exitCode, c.seconds, c.peakRssMb]),
    ),
    `Peak memory of one worker process: ${r.workers.peakRssMb} MB.`,
    "",
  ].join("\n");
}

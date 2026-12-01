import {
  AD_DESTINATIONS,
  type AdDestinationName,
  CONVERSION_ACTIONS,
  type ConversionActionName,
  CURRENCY,
  conversionValue,
  MEASUREMENT,
  MEASUREMENT_VERSION,
  PLATFORM_MEASUREMENT,
  SIGNAL_VERSION,
  type SiteVertical,
  type ValueRule,
} from "@repo/core";
import type { Prisma, PrismaClient } from "@repo/db";
import { addDays, isDate } from "./dates.ts";
import { type MatchCoverage, matchCoverage } from "./quality.ts";
import { REASONS, type ReasonInfo, reasonInfo } from "./rules.ts";

/**
 * The ledger against the measurement plan (`measurement-1`, ADR 0021), per destination and conversion
 * action: volume against each platform's guidance, the values sent, conversions that came after the
 * attribution window, primary actions nothing was sent for, and match quality. Read-only. Every number is
 * the ledger's own, never a platform's report.
 */

const EVENT_FIELDS = {
  select: {
    action: true,
    eventTime: true,
    clickAt: true,
    value: true,
    currency: true,
    lead: { select: { site: { select: { vertical: true, sensitive: true } } } },
    deliveryStatuses: { select: { destination: true, state: true, reason: true } },
    deliveryAttempts: {
      select: { destination: true, mode: true, requestRedacted: true },
      orderBy: { id: "asc" },
    },
  },
} as const satisfies Prisma.ConversionEventDefaultArgs;

export type MeasurementEvent = Prisma.ConversionEventGetPayload<typeof EVENT_FIELDS>;
type Attempt = MeasurementEvent["deliveryAttempts"][number];

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const first = (value: unknown) => record(Array.isArray(value) ? value[0] : undefined);

export interface SentValue {
  value: number | null;
  currency: string | null;
}

/** The value and currency one stored request carried, in each platform's own field names. */
export function valueSent(destination: AdDestinationName, request: unknown): SentValue {
  const body = record(request);
  const read = (from: Record<string, unknown>, value: string, currency: string): SentValue => ({
    value: typeof from[value] === "number" ? (from[value] as number) : null,
    currency: typeof from[currency] === "string" ? (from[currency] as string) : null,
  });
  switch (destination) {
    case "google":
      return read(first(body.events), "conversionValue", "currency");
    case "meta":
      return read(record(first(body.data).custom_data), "value", "currency");
    case "microsoft":
      return read(first(body.OfflineConversions), "ConversionValue", "ConversionCurrencyCode");
    case "tiktok":
      return read(record(first(body.data).properties), "value", "currency");
  }
}

export const VALUE_PROBLEMS = [
  "wrong_value",
  "missing_value",
  "unexpected_value",
  "wrong_currency",
] as const;
export type ValueProblem = (typeof VALUE_PROBLEMS)[number];

/**
 * What is wrong with one sent value under the configured rule, if anything. A deal amount is compared with
 * the one stored on the conversion: the CRM isn't read again.
 */
export function valueProblem(
  rule: ValueRule,
  event: Pick<MeasurementEvent, "action" | "value">,
  site: { vertical: SiteVertical; sensitive: boolean },
  sent: SentValue,
): ValueProblem | null {
  const stored = event.value === null ? null : Number(event.value);
  let expected: number | null = null;
  if (rule === "fixed_table") {
    expected = conversionValue({ ...site, action: event.action });
  } else if (rule === "deal_amount" && !site.sensitive) {
    expected = stored;
  }
  if (expected === null) {
    return sent.value === null && sent.currency === null ? null : "unexpected_value";
  }
  if (sent.value === null) return "missing_value";
  if (sent.value !== expected) return "wrong_value";
  return sent.currency === CURRENCY ? null : "wrong_currency";
}

export type MeasurementFlagCode =
  | "too_few_to_optimise"
  | "primary_no_sends"
  | "value_mismatch"
  | "late_for_window"
  | "sent_despite_not_sent";

export const MEASUREMENT_FLAGS: Record<MeasurementFlagCode, ReasonInfo> = {
  too_few_to_optimise: {
    plain: "Fewer accepted conversions than the platform's volume guidance.",
    todo: "Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.",
  },
  primary_no_sends: {
    plain: "The plan makes this the bidding action and nothing was sent for it.",
    todo: "Don't bid on it. Check that the stage is being recorded and read the reconciliation's reasons.",
  },
  value_mismatch: {
    plain: "A sent value or currency differs from the configured rule.",
    todo: "Don't use value bidding on it until fixed: compare the ledger's request with signals.ts and the site's settings.",
  },
  late_for_window: {
    plain: "Conversions happened later after the click than the attribution window.",
    todo: "The platform won't credit them. Lengthen the window if the platform allows it, or optimise for an earlier stage.",
  },
  sent_despite_not_sent: {
    plain: "Requests left for an action the plan says is never sent here.",
    todo: "Check which routing version sent them; routing-4 and later refuse.",
  },
};

export interface MeasurementFlag {
  code: MeasurementFlagCode;
  detail: string;
}

export interface MeasurementRow {
  destination: AdDestinationName;
  action: ConversionActionName;
  role: "primary" | "secondary" | "not_sent";
  /** Conversions recorded in the window (the same for every destination). */
  recorded: number;
  /** Of those, how many a request left for. */
  sent: number;
  accepted: number;
  /** Sent, with no answer: never counted as accepted. */
  unknown: number;
  /** Accepted conversions in the guidance's own period, ending on the window's last day. */
  volume: { count: number; needed: number; days: number; met: boolean };
  values: { checked: number; unchecked: number; problems: Partial<Record<ValueProblem, number>> };
  /** Of the conversions sent or refused for click age: click → conversion against the click window. */
  late: { late: number; measured: number; noClickTime: number };
  coverage: MatchCoverage;
  flags: MeasurementFlag[];
}

export interface MeasurementReport {
  from: string;
  to: string;
  days: number;
  generatedAt: Date;
  versions: { measurement: string; signal: string };
  rows: MeasurementRow[];
  /** Requests in the window by mode: only `ingest` can record a conversion in an account. */
  sendModes: Record<string, number>;
  /** Why requests didn't leave, for rows with nothing sent. */
  notSentReasons: {
    destination: AdDestinationName;
    action: string;
    reason: string;
    count: number;
  }[];
}

/** The funnels, earliest first: what "an earlier stage" means. */
const LADDERS: readonly (readonly ConversionActionName[])[] = [
  ["lead", "mql", "sql_accepted", "showed", "closed_won"],
  ["lead", "qualified_call", "verified", "showed", "admit"],
  ["call", "qualified_call"],
];

const DAY_MS = 86_400_000;
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export interface MeasureOptions {
  /** The window's last day (UTC), inclusive. */
  to: string;
  days: number;
  now?: Date;
}

/** The longest period any guidance counts over: how far back the events are needed. */
export function lookbackDays(days: number): number {
  return Math.max(days, ...Object.values(PLATFORM_MEASUREMENT).map((p) => p.volume.days ?? 0));
}

/** Pure: the same events give the same report. */
export function measure(
  events: readonly MeasurementEvent[],
  options: MeasureOptions,
): MeasurementReport {
  const { to, days } = options;
  if (!isDate(to)) throw new RangeError(`not a date: ${to}`);
  const from = addDays(to, 1 - days);
  const end = midnight(to).getTime() + DAY_MS;
  const since = (count: number) => end - count * DAY_MS;
  const within = (event: MeasurementEvent, count: number) => {
    const at = event.eventTime.getTime();
    return at >= since(count) && at < end;
  };
  const inWindow = events.filter((e) => within(e, days));
  const sendsTo = (event: MeasurementEvent, destination: AdDestinationName): Attempt[] =>
    event.deliveryAttempts.filter(
      (a) => a.destination === destination && a.mode !== "validate_only",
    );
  const statusAt = (event: MeasurementEvent, destination: AdDestinationName) =>
    event.deliveryStatuses.find((s) => s.destination === destination);

  const sendModes: Record<string, number> = {};
  for (const event of inWindow) {
    for (const { mode } of event.deliveryAttempts) sendModes[mode] = (sendModes[mode] ?? 0) + 1;
  }

  const reasons = new Map<string, MeasurementReport["notSentReasons"][number]>();
  const rows = AD_DESTINATIONS.flatMap((destination) => {
    const platform = PLATFORM_MEASUREMENT[destination];
    const period = platform.volume.days ?? days;
    const actions = Object.keys(CONVERSION_ACTIONS) as ConversionActionName[];
    const acceptedIn = (action: ConversionActionName) =>
      events.filter(
        (e) =>
          e.action === action &&
          within(e, period) &&
          statusAt(e, destination)?.state === "accepted",
      ).length;
    const enough = (action: ConversionActionName) =>
      acceptedIn(action) >= platform.volume.conversions;

    return actions.map((action): MeasurementRow => {
      const plan = MEASUREMENT[destination][action];
      const mine = inWindow.filter((e) => e.action === action);
      const sent = mine.filter((e) => sendsTo(e, destination).length > 0);
      const state = (name: string) =>
        mine.filter((e) => statusAt(e, destination)?.state === name).length;

      const values: MeasurementRow["values"] = { checked: 0, unchecked: 0, problems: {} };
      if (plan.sent) {
        for (const event of sent) {
          const site = event.lead.site;
          if (!site) {
            values.unchecked++;
            continue;
          }
          values.checked++;
          const request = sendsTo(event, destination).at(-1)?.requestRedacted;
          const problem = valueProblem(
            plan.value,
            event,
            { vertical: site.vertical, sensitive: site.sensitive },
            valueSent(destination, request),
          );
          if (problem) values.problems[problem] = (values.problems[problem] ?? 0) + 1;
        }
      }

      // A click too old for the platform was refused before sending: it is late too.
      const attributable = mine.filter(
        (e) =>
          sendsTo(e, destination).length > 0 ||
          statusAt(e, destination)?.reason === "click_expired",
      );
      const timed = attributable.filter((e) => e.clickAt !== null);
      const late = {
        late: timed.filter(
          (e) =>
            e.eventTime.getTime() - (e.clickAt as Date).getTime() >
            platform.window.clickDays * DAY_MS,
        ).length,
        measured: timed.length,
        noClickTime: attributable.length - timed.length,
      };

      for (const event of mine) {
        const status = statusAt(event, destination);
        if (sendsTo(event, destination).length > 0) continue;
        // The code only: the text after a colon can hold a platform's words.
        const code = (status?.reason ?? status?.state ?? "not_yet_processed").split(
          ":",
        )[0] as string;
        const reason =
          status?.state === "pending" && REASONS[`waiting_${code}`] ? `waiting_${code}` : code;
        const key = `${destination}|${action}|${reason}`;
        const found = reasons.get(key);
        if (found) found.count++;
        else reasons.set(key, { destination, action, reason, count: 1 });
      }

      const count = acceptedIn(action);
      const volume = {
        count,
        needed: platform.volume.conversions,
        days: period,
        met: count >= platform.volume.conversions,
      };
      const flags: MeasurementFlag[] = [];
      const flag = (code: MeasurementFlagCode, detail: string) => flags.push({ code, detail });
      if (!plan.sent) {
        if (sent.length > 0) flag("sent_despite_not_sent", `${sent.length} sent`);
      } else {
        if (plan.role === "primary" && sent.length === 0) {
          flag("primary_no_sends", `0 sent of ${mine.length} recorded`);
        } else if (plan.role === "primary" && !volume.met) {
          const before = [
            ...new Set(
              LADDERS.flatMap((ladder) => ladder.slice(0, Math.max(0, ladder.indexOf(action)))),
            ),
          ];
          const earlier = before.filter(enough);
          flag(
            "too_few_to_optimise",
            `${volume.count} accepted in ${volume.days} days, guidance ${volume.needed}. ` +
              (earlier.length > 0
                ? `Earlier stages that meet it: ${earlier.join(", ")}.`
                : before.length > 0
                  ? "No earlier stage meets it either."
                  : "It is the first stage: there is nothing earlier to optimise for."),
          );
        }
        const wrong = Object.entries(values.problems);
        if (wrong.length > 0) {
          flag(
            "value_mismatch",
            `${wrong.map(([problem, n]) => `${problem} ${n}`).join(", ")} of ${values.checked} checked`,
          );
        }
        if (late.late > 0) {
          flag(
            "late_for_window",
            `${late.late} of ${late.measured} (${share(late.late, late.measured)}) later than ` +
              `${platform.window.clickDays} days after the click`,
          );
        }
      }

      return {
        destination,
        action,
        role: plan.sent ? plan.role : "not_sent",
        recorded: mine.length,
        sent: sent.length,
        accepted: state("accepted"),
        unknown: state("unknown"),
        volume,
        values,
        late,
        coverage: matchCoverage(sent).find((c) => c.destination === destination) as MatchCoverage,
        flags,
      };
    });
  });

  return {
    from,
    to,
    days,
    generatedAt: options.now ?? new Date(),
    versions: { measurement: MEASUREMENT_VERSION, signal: SIGNAL_VERSION },
    rows,
    sendModes,
    notSentReasons: [...reasons].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r),
  };
}

/** Read the events the report needs. Nothing is written, and no name, email or phone is read. */
export async function measurementReport(
  prisma: PrismaClient,
  options: MeasureOptions & { siteIds?: string[] },
): Promise<MeasurementReport> {
  const end = new Date(midnight(options.to).getTime() + DAY_MS);
  const start = new Date(end.getTime() - lookbackDays(options.days) * DAY_MS);
  const events = await prisma.conversionEvent.findMany({
    where: {
      eventTime: { gte: start, lt: end },
      ...(options.siteIds ? { lead: { siteId: { in: options.siteIds } } } : {}),
    },
    ...EVENT_FIELDS,
  });
  return measure(events, options);
}

function share(n: number, of: number): string {
  return of === 0 ? "-" : `${Math.round((n / of) * 100)}%`;
}

const table = (head: readonly string[], body: readonly (string | number)[][]) =>
  body.length === 0
    ? "None."
    : [head, head.map(() => "---"), ...body].map((r) => `| ${r.join(" | ")} |`).join("\n");

export function formatMeasurement(report: MeasurementReport): string {
  const planned = report.rows.filter((r) => r.role !== "not_sent");
  // An action with nothing recorded has nothing to show, unless it is meant to bid or is flagged.
  const shown = planned.filter((r) => r.recorded > 0 || r.flags.length > 0);
  const flagged = report.rows.flatMap((row) => row.flags.map((flag) => ({ row, flag })));
  const modes = Object.entries(report.sendModes)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([mode, n]) => `${mode} ${n}`)
    .join(", ");
  const notSent = AD_DESTINATIONS.flatMap((destination) =>
    Object.entries(MEASUREMENT[destination]).flatMap(([action, plan]) =>
      plan.sent ? [] : [[destination, action, plan.reason]],
    ),
  );
  const lines = [
    `# Measurement check, conversions of ${report.from} to ${report.to} (${report.days} days, UTC)`,
    "",
    `Made ${report.generatedAt.toISOString()}. Plan ${report.versions.measurement}, values ` +
      `${report.versions.signal}. Requests by mode: ${modes || "none"}.`,
    "",
    "These are the ledger's counts, not a platform's report. A `test_event` or `validate_only` request, and",
    "anything a local fake accepted, trains no bidding system. Counts pool every site, while the guidance is",
    "per account, ad set or campaign: below it is certainly too few; at or above it proves nothing for any one",
    "campaign.",
    "",
    "## What to do",
    "",
    table(
      ["Destination", "Action", "Plan", "Flag", "What was found", "In plain words", "What to do"],
      flagged.map(({ row, flag }) => [
        row.destination,
        row.action,
        row.role,
        flag.code,
        flag.detail,
        MEASUREMENT_FLAGS[flag.code].plain,
        MEASUREMENT_FLAGS[flag.code].todo,
      ]),
    ),
    "",
    "## Volume against the guidance",
    "",
    "Accepted means the ledger's `accepted` state. `unknown` (sent, no answer) is never counted as accepted.",
    "",
    table(
      [
        "Destination",
        "Action",
        "Plan",
        "Recorded",
        "Sent",
        "Accepted",
        "Unknown",
        "Accepted in guidance period",
        "Guidance",
        "Enough",
      ],
      shown.map((r) => [
        r.destination,
        r.action,
        r.role,
        r.recorded,
        r.sent,
        r.accepted,
        r.unknown,
        `${r.volume.count} in ${r.volume.days} d`,
        `${r.volume.needed} per ${PLATFORM_MEASUREMENT[r.destination].volume.scope}`,
        r.volume.met ? "yes" : "no",
      ]),
    ),
    "",
    "## Values, lateness and match quality",
    "",
    "Of sent conversions. Late: the conversion happened longer after the click than the plan's click window",
    "(clicks refused as too old are included). Email and phone go out hashed, with consent, never to Google or",
    "Microsoft. A conversion stores one click time (Google's where known, then Meta's, Microsoft's,",
    "TikTok's), so a lead with two platforms' clicks is timed by the first.",
    "",
    table(
      [
        "Destination",
        "Action",
        "Value rule",
        "Values checked",
        "Mismatched",
        "Click window",
        "Late / timed",
        "No click time",
        "Own click ID",
        "Email or phone",
      ],
      shown.map((r) => {
        const plan = MEASUREMENT[r.destination][r.action];
        const mismatched = Object.values(r.values.problems).reduce((a, b) => a + b, 0);
        return [
          r.destination,
          r.action,
          plan.sent ? plan.value : "-",
          r.values.checked,
          mismatched,
          `${PLATFORM_MEASUREMENT[r.destination].window.clickDays} d`,
          `${r.late.late} / ${r.late.measured} (${share(r.late.late, r.late.measured)})`,
          r.late.noClickTime,
          share(r.coverage.withClickId, r.coverage.sent),
          share(r.coverage.withEmailOrPhone, r.coverage.sent),
        ];
      }),
    ),
    "",
    "## Why conversions weren't sent",
    "",
    table(
      ["Destination", "Action", "Count", "Reason", "In plain words"],
      report.notSentReasons.map((r) => [
        r.destination,
        r.action,
        r.count,
        r.reason,
        reasonInfo(r.reason).plain,
      ]),
    ),
    "",
    "## Never sent, by plan",
    "",
    table(["Destination", "Action", "Reason"], notSent),
    "",
    "## Not confirmed",
    "",
    ...AD_DESTINATIONS.flatMap((destination) =>
      PLATFORM_MEASUREMENT[destination].unverified.map(
        (text) => `- ${destination}: **UNVERIFIED** ${text}`,
      ),
    ),
  ];
  return `${lines.join("\n")}\n`;
}

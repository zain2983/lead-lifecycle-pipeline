import type { AdDestinationName, ConversionActionName } from "@repo/core";
import { describe, expect, it } from "vitest";
import {
  formatMeasurement,
  lookbackDays,
  type MeasurementEvent,
  measure,
  valueSent,
} from "../src/measurement.ts";

const DAY = 86_400_000;
const TO = "2026-11-30";
const at = (daysBack: number) => new Date(Date.parse(`${TO}T12:00:00Z`) - daysBack * DAY);

/** A request as each platform's redacted ledger row holds its value. */
function request(destination: AdDestinationName, value: number | null, currency = "USD") {
  const has = value !== null;
  switch (destination) {
    case "google":
      return { events: [has ? { conversionValue: value, currency } : {}] };
    case "meta":
      return { data: [has ? { custom_data: { value, currency } } : {}] };
    case "microsoft":
      return {
        OfflineConversions: [
          has ? { ConversionValue: value, ConversionCurrencyCode: currency } : {},
        ],
      };
    case "tiktok":
      return { data: [has ? { properties: { value, currency } } : {}] };
  }
}

interface Fake {
  action: ConversionActionName;
  destination?: AdDestinationName;
  daysBack?: number;
  /** Days from the click to the conversion; null: no click time. */
  lag?: number | null;
  stored?: number | null;
  sent?: number | null;
  currency?: string;
  state?: "accepted" | "unknown" | "rejected" | "not_sent_policy";
  reason?: string;
  mode?: "ingest" | "test_event" | "validate_only";
  vertical?: "b2b_saas" | "rehab" | "clinic";
  sensitive?: boolean;
}

function event(fake: Fake): MeasurementEvent {
  const {
    action,
    destination = "google",
    daysBack = 1,
    lag = 2,
    state = "accepted",
    mode = "ingest",
    vertical = "b2b_saas",
    sensitive = false,
  } = fake;
  const stored = fake.stored === undefined ? 520 : fake.stored;
  const sent = fake.sent === undefined ? stored : fake.sent;
  const eventTime = at(daysBack);
  return {
    action,
    eventTime,
    clickAt: lag === null ? null : new Date(eventTime.getTime() - lag * DAY),
    value: stored as unknown as MeasurementEvent["value"],
    currency: stored === null ? null : "USD",
    lead: { site: { vertical, sensitive } },
    deliveryStatuses: [{ destination, state, reason: fake.reason ?? null }],
    deliveryAttempts:
      state === "not_sent_policy"
        ? []
        : [{ destination, mode, requestRedacted: request(destination, sent, fake.currency) }],
  };
}

const many = (n: number, fake: Fake) => Array.from({ length: n }, () => event(fake));
const run = (events: MeasurementEvent[], days = 30) => measure(events, { to: TO, days });
const row = (
  report: ReturnType<typeof run>,
  destination: AdDestinationName,
  action: ConversionActionName,
) => {
  const found = report.rows.find((r) => r.destination === destination && r.action === action);
  if (!found) throw new Error(`no row ${destination} ${action}`);
  return found;
};
const codes = (r: { flags: { code: string }[] }) => r.flags.map((f) => f.code);

describe("measure", () => {
  it("has a row for every destination and action, even with nothing recorded", () => {
    const report = run([]);
    expect(report.rows).toHaveLength(4 * 9);
    expect(codes(row(report, "google", "sql_accepted"))).toEqual(["primary_no_sends"]);
    expect(codes(row(report, "meta", "lead"))).toEqual(["primary_no_sends"]);
    // A secondary action with nothing sent is not a finding.
    expect(codes(row(report, "google", "mql"))).toEqual([]);
  });

  it("flags a primary action below the volume guidance and names an earlier stage that meets it", () => {
    const report = run([
      ...many(14, { action: "sql_accepted" }),
      ...many(15, { action: "mql", stored: 260 }),
    ]);
    const sql = row(report, "google", "sql_accepted");
    expect(sql.volume).toEqual({ count: 14, needed: 15, days: 30, met: false });
    expect(codes(sql)).toEqual(["too_few_to_optimise"]);
    expect(sql.flags[0]?.detail).toContain("Earlier stages that meet it: mql.");
    expect(codes(row(run(many(15, { action: "sql_accepted" })), "google", "sql_accepted"))).toEqual(
      [],
    );
  });

  it("says there is no earlier stage for the first one", () => {
    const report = run(many(1, { action: "lead", destination: "meta", stored: 104 }));
    expect(row(report, "meta", "lead").flags[0]?.detail).toContain("nothing earlier");
  });

  it("counts only accepted conversions towards volume, never an unknown one", () => {
    const report = run([
      ...many(14, { action: "sql_accepted" }),
      ...many(5, { action: "sql_accepted", state: "unknown" }),
      ...many(5, { action: "sql_accepted", state: "rejected" }),
    ]);
    const sql = row(report, "google", "sql_accepted");
    expect(sql).toMatchObject({ recorded: 24, sent: 24, accepted: 14, unknown: 5 });
    expect(sql.volume.met).toBe(false);
  });

  it("counts volume over the guidance's own period, whatever the report window", () => {
    // Google counts 30 days, so a 7-day report still looks back 30.
    const google = run(many(15, { action: "sql_accepted", daysBack: 20 }), 7);
    expect(row(google, "google", "sql_accepted")).toMatchObject({
      recorded: 0,
      volume: { count: 15, days: 30, met: true },
    });
    // Meta counts 7 days, so older conversions of a 30-day report don't help.
    const meta = run(many(60, { action: "lead", destination: "meta", daysBack: 10, stored: 104 }));
    expect(row(meta, "meta", "lead")).toMatchObject({
      accepted: 60,
      volume: { count: 0, needed: 50, days: 7, met: false },
    });
    expect(lookbackDays(7)).toBe(30);
    expect(lookbackDays(90)).toBe(90);
  });

  it("leaves out conversions outside the window", () => {
    const report = run([
      event({ action: "sql_accepted", daysBack: -1 }),
      event({ action: "sql_accepted", daysBack: 40 }),
    ]);
    expect(row(report, "google", "sql_accepted")).toMatchObject({
      recorded: 0,
      volume: { count: 0 },
    });
  });

  it("compares sent values and currency with the configured rule", () => {
    const report = run([
      event({ action: "sql_accepted" }),
      event({ action: "sql_accepted", stored: 99 }),
      event({ action: "sql_accepted", sent: null }),
      event({ action: "sql_accepted", currency: "EUR" }),
      // A deal amount is compared with the stored one; a deal with none sends none.
      event({ action: "closed_won", stored: 2400 }),
      event({ action: "closed_won", stored: null }),
      event({ action: "closed_won", stored: 2400, sent: 2000 }),
      // A sensitive non-rehab site must send no value for a won deal.
      event({ action: "closed_won", vertical: "clinic", sensitive: true, stored: 900 }),
    ]);
    expect(row(report, "google", "sql_accepted").values).toEqual({
      checked: 4,
      unchecked: 0,
      problems: { wrong_value: 1, missing_value: 1, wrong_currency: 1 },
    });
    const won = row(report, "google", "closed_won");
    expect(won.values.problems).toEqual({ wrong_value: 1, unexpected_value: 1 });
    expect(codes(won)).toContain("value_mismatch");
  });

  it("reads the value from each platform's request", () => {
    for (const destination of ["google", "meta", "microsoft", "tiktok"] as const) {
      expect(valueSent(destination, request(destination, 104))).toEqual({
        value: 104,
        currency: "USD",
      });
      expect(valueSent(destination, request(destination, null))).toEqual({
        value: null,
        currency: null,
      });
    }
  });

  it("counts conversions later than the click window, including clicks refused as too old", () => {
    const meta = { action: "sql_accepted", destination: "meta" } as const;
    const report = run([
      event({ ...meta, lag: 7 }),
      event({ ...meta, lag: 8 }),
      event({ ...meta, lag: null }),
      event({ ...meta, lag: 100, state: "not_sent_policy", reason: "click_expired" }),
      // Withheld for another reason: not this destination's to attribute.
      event({ ...meta, lag: 30, state: "not_sent_policy", reason: "no_own_click_id" }),
    ]);
    const found = row(report, "meta", "sql_accepted");
    expect(found.late).toEqual({ late: 2, measured: 3, noClickTime: 1 });
    expect(found.flags).toEqual([
      { code: "late_for_window", detail: "2 of 3 (67%) later than 7 days after the click" },
    ]);
  });

  it("doesn't count a validate_only request as a send", () => {
    const report = run([
      event({ action: "sql_accepted", mode: "validate_only", state: "unknown" }),
    ]);
    expect(row(report, "google", "sql_accepted").sent).toBe(0);
    expect(report.sendModes).toEqual({ validate_only: 1 });
  });

  it("flags a request for an action the plan never sends", () => {
    const report = run([event({ action: "mql", destination: "tiktok" })]);
    expect(codes(row(report, "tiktok", "mql"))).toEqual(["sent_despite_not_sent"]);
  });

  it("reports why nothing was sent by its code alone", () => {
    const report = run([
      event({ action: "mql", state: "not_sent_policy", reason: "local_validation: some detail" }),
    ]);
    expect(report.notSentReasons).toContainEqual({
      destination: "google",
      action: "mql",
      reason: "local_validation",
      count: 1,
    });
  });

  it("writes each flag in plain English, with the reasons nothing was sent", () => {
    const text = formatMeasurement(
      run([
        event({ action: "sql_accepted" }),
        event({ action: "mql", state: "not_sent_policy", reason: "consent_denied" }),
      ]),
    );
    expect(text).toContain("Too few to optimise");
    expect(text).toContain("The visitor refused ad data sharing.");
    expect(text).toContain("## Never sent, by plan");
    expect(text).toContain("**UNVERIFIED**");
  });
});

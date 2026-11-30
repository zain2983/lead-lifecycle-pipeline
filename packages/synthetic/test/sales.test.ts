import { describe, expect, it } from "vitest";
import { planSales, type SalesCandidate } from "../src/sales.ts";

const candidate = (over: Partial<SalesCandidate> = {}): SalesCandidate => ({
  key: "s42-demo-01",
  disposition: "qualified",
  lifecycleStage: "lead",
  outcome: {
    sqlAccepted: true,
    meetingBooked: true,
    showed: true,
    won: true,
    currency: "USD",
    wonValueCents: 240_000,
    refundedCents: null,
  },
  ...over,
});

describe("planSales", () => {
  it("moves a lead as far as the days allow, in order, and is deterministic", () => {
    const all = planSales(candidate(), 60, 42);
    expect(all.due).toEqual(["sql_accepted", "showed", "closed_won"]);
    expect(all.wonAmount).toBe(2400);
    const { sql_accepted: sql, showed, closed_won: won } = all.lagDays;
    expect((sql as number) < (showed as number) && (showed as number) < (won as number)).toBe(true);
    expect(planSales(candidate(), sql as number, 42).due).toEqual(["sql_accepted"]);
    expect(planSales(candidate(), 0, 42).due).toEqual([]);
    expect(planSales(candidate(), 60, 42)).toEqual(all);
  });

  it("touches only approved-qualified leads, and never moves a stage backwards", () => {
    for (const disposition of ["nurture", "spam", null]) {
      expect(planSales(candidate({ disposition }), 60, 42).due).toEqual([]);
    }
    expect(planSales(candidate({ lifecycleStage: "customer" }), 60, 42).due).toEqual([
      "showed",
      "closed_won",
    ]);
  });

  it("follows the record's own outcome: a no-show is never showed or won", () => {
    const base = candidate().outcome;
    const noShow = { ...base, showed: false, won: false, wonValueCents: null } as typeof base;
    expect(planSales(candidate({ outcome: noShow }), 60, 42).due).toEqual(["sql_accepted"]);
    const rejected = { ...noShow, sqlAccepted: false } as typeof base;
    expect(planSales(candidate({ outcome: rejected }), 60, 42).due).toEqual([]);
  });

  it("draws a share for leads without an outcome of their own", () => {
    const moved = Array.from({ length: 200 }, (_, i) =>
      planSales(candidate({ key: `k${i}`, outcome: null }), 60, 42),
    ).filter((plan) => plan.due.length > 0).length;
    expect(moved).toBeGreaterThan(60);
    expect(moved).toBeLessThan(140);
  });
});

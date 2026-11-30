import { createRng } from "./random.ts";
import type { SalesOutcome } from "./scenarios.ts";

/**
 * The sales simulator's decisions (PLAN Phase 10.5): which approved-qualified leads a sales team would
 * move to SQL, showed and won, and after how long. Pure and seeded: the same inputs give the same plan.
 *
 * `days` is how much sales time has passed since each lead arrived. A step whose lag is within it is due.
 * The writes themselves happen now, and keep the time HubSpot gives them: nothing is backdated.
 * Stages only move forward.
 */
export const LIFECYCLE_ORDER = [
  "subscriber",
  "lead",
  "marketingqualifiedlead",
  "salesqualifiedlead",
  "opportunity",
  "customer",
] as const;

export type SalesStep = "sql_accepted" | "showed" | "closed_won";

export interface SalesCandidate {
  key: string;
  disposition: string | null;
  lifecycleStage: string | null;
  /** The synthetic record's own outcome, where it has one. */
  outcome: SalesOutcome | null;
}

export interface SalesPlan {
  key: string;
  /** Each step with the day it happens on; only the due ones are listed in `due`. */
  lagDays: Record<SalesStep, number | null>;
  due: SalesStep[];
  /** Whole US dollars; null when the lead isn't won. */
  wonAmount: number | null;
  /** Why nothing is due, when nothing is. */
  note?: string;
}

/** Assumed rates for a qualified lead without an outcome of its own (docs/signal-design.md). */
const RATES = { sql: 0.5, showed: 0.8, won: 0.25 } as const;
const AMOUNTS = [1_800, 2_400, 3_600] as const;

export function planSales(candidate: SalesCandidate, days: number, seed: number): SalesPlan {
  const rng = createRng(seed, `sales|${candidate.key}`);
  const lag = {
    sql_accepted: rng.int(1, 3),
    showed: 0,
    closed_won: 0,
  };
  lag.showed = lag.sql_accepted + rng.int(2, 7);
  lag.closed_won = lag.showed + rng.int(5, 20);
  const drawn = {
    sql: rng.chance(RATES.sql),
    showed: rng.chance(RATES.showed),
    won: rng.chance(RATES.won),
    amount: rng.pick(AMOUNTS),
  };
  const o = candidate.outcome;
  const reaches = o
    ? { sql: o.sqlAccepted, showed: o.showed === true, won: o.won }
    : { sql: drawn.sql, showed: drawn.sql && drawn.showed, won: false };
  if (!o) reaches.won = reaches.showed && drawn.won;

  const lagDays: SalesPlan["lagDays"] = {
    sql_accepted: reaches.sql ? lag.sql_accepted : null,
    showed: reaches.showed ? lag.showed : null,
    closed_won: reaches.won ? lag.closed_won : null,
  };
  const wonAmount = reaches.won
    ? o?.wonValueCents != null
      ? o.wonValueCents / 100
      : drawn.amount
    : null;
  const none = (note: string): SalesPlan => ({
    key: candidate.key,
    lagDays,
    due: [],
    wonAmount,
    note,
  });
  if (candidate.disposition !== "qualified") return none("not approved as qualified");
  if (!reaches.sql) return none("sales never accepts this lead");

  const at = (LIFECYCLE_ORDER as readonly string[]).indexOf(candidate.lifecycleStage ?? "");
  const due = (["sql_accepted", "showed", "closed_won"] as const).filter((step) => {
    const when = lagDays[step];
    if (when === null || when > days) return false;
    // Forward only: a stage already reached or passed is left alone.
    return step !== "sql_accepted" || at < LIFECYCLE_ORDER.indexOf("salesqualifiedlead");
  });
  return due.length > 0
    ? { key: candidate.key, lagDays, due, wonAmount }
    : none("nothing is due within these days, or it already happened");
}

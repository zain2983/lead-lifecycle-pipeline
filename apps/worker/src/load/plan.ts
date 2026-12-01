import { createRng } from "@repo/synthetic";

/**
 * What a load run will simulate, decided before anything is written: visits, the forms they send and the
 * sales team's later work. Pure and seeded, so a seed names one data set. The funnel's shares are those of
 * the Phase 13 simulator (scenario/world.ts): invented, not measurements.
 */
export interface PlannedChange {
  kind: "disposition" | "lifecycle" | "deal";
  value: "qualified" | "nurture" | "spam" | "duplicate" | "mql" | "sql" | "showed" | "won";
  /** Position between the submission and now, 0 to 1. */
  at: number;
  /** True: a conversion event should come of it. */
  converts: boolean;
}

export interface PlannedVisit {
  n: number;
  /** Position inside the load window, 0 to 1. */
  at: number;
  sensitive: boolean;
  channel: "google" | "meta" | "none";
  consent: "granted" | "denied" | "unspecified";
  gpc: boolean;
  submits: boolean;
  withPortal: boolean;
  /** The same person sends the form a second time: a second lead, one contact. */
  repeats: boolean;
  changes: PlannedChange[];
}

export interface Plan {
  visits: PlannedVisit[];
  leads: number;
  /** Conversion events the plan should produce if nothing fails. */
  conversions: number;
}

export function planLoad(target: number, seed: number): Plan {
  if (!Number.isInteger(target) || target < 1) throw new RangeError("events must be positive");
  const rng = createRng(seed, "load");
  const visits: PlannedVisit[] = [];
  let conversions = 0;
  let leads = 0;
  for (let n = 1; conversions < target; n++) {
    const r = rng.fork(`visit-${n}`);
    const channel = r.next();
    const consent = r.next();
    const visit: PlannedVisit = {
      n,
      at: r.next(),
      sensitive: !r.chance(0.75),
      channel: channel < 0.5 ? "google" : channel < 0.85 ? "meta" : "none",
      consent: consent < 0.78 ? "granted" : consent < 0.9 ? "denied" : "unspecified",
      gpc: r.chance(0.08),
      submits: r.chance(0.65),
      withPortal: !r.chance(0.03),
      repeats: false,
      changes: [],
    };
    visits.push(visit);
    if (!visit.submits) continue;
    leads++;
    conversions++;
    if (!visit.withPortal) continue;
    visit.repeats = r.chance(0.05);
    if (visit.repeats) {
      leads++;
      conversions++;
    }
    const outcome = r.next();
    if (outcome < 0.12) continue; // Nothing yet.
    const disposition =
      outcome < 0.62
        ? "qualified"
        : outcome < 0.8
          ? "nurture"
          : outcome < 0.9
            ? "spam"
            : "duplicate";
    const qualified = disposition === "qualified";
    const add = (change: PlannedChange) => {
      visit.changes.push(change);
      if (change.converts) conversions++;
    };
    add({ kind: "disposition", value: disposition, at: 0.1, converts: qualified });
    if (!qualified) continue;
    // The same stage a second time: counted once.
    if (r.chance(0.12)) add({ kind: "lifecycle", value: "mql", at: 0.2, converts: false });
    if (!r.chance(0.65)) continue;
    add({ kind: "lifecycle", value: "sql", at: 0.35, converts: true });
    if (!r.chance(0.7)) continue;
    add({ kind: "deal", value: "showed", at: 0.6, converts: true });
    if (r.chance(0.4)) add({ kind: "deal", value: "won", at: 0.85, converts: true });
  }
  return { visits, leads, conversions };
}

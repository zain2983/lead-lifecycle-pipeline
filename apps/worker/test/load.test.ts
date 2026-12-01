import { describe, expect, it } from "vitest";
import { parseLoadArgs } from "../src/load/cli.ts";
import { assertLocalOnly, loadTestEnv } from "../src/load/env.ts";
import { createPace, maxInWindow } from "../src/load/pace.ts";
import { planLoad } from "../src/load/plan.ts";

/** The load run's pure parts. The run itself needs an empty database: `pnpm scenario load`. */
const local = "postgresql://app:app@localhost:5433/load";
const urls = {
  hubspot: "http://127.0.0.1:1",
  meta: "http://127.0.0.1:2",
  google: "http://127.0.0.1:3",
};

describe("the load plan", () => {
  it("is the same for the same seed, and reaches the number of conversions asked for", () => {
    const plan = planLoad(2_000, 7);
    expect(planLoad(2_000, 7)).toEqual(plan);
    expect(planLoad(2_000, 8)).not.toEqual(plan);
    expect(plan.conversions).toBeGreaterThanOrEqual(2_000);
    expect(plan.conversions).toBeLessThan(2_010);
    const counted = plan.visits.reduce(
      (sum, v) =>
        sum +
        (v.submits ? 1 : 0) +
        (v.repeats ? 1 : 0) +
        v.changes.filter((c) => c.converts).length,
      0,
    );
    expect(counted).toBe(plan.conversions);
  });
});

describe("a load run's safety", () => {
  it("takes only a local database and mock servers on this machine", () => {
    expect(() => assertLocalOnly(local, local, Object.values(urls))).not.toThrow();
    const hosted = "postgresql://app:secret@db.pooler.example.com:6543/postgres";
    expect(() => assertLocalOnly(hosted, local, [])).toThrow(/localhost/);
    expect(() => assertLocalOnly(local, hosted, [])).toThrow(/localhost/);
    expect(() => assertLocalOnly(local, local, ["https://api.hubapi.com"])).toThrow(/mock/);
    expect(() => assertLocalOnly(local, local, ["https://graph.facebook.com"])).toThrow(/mock/);
  });

  it("builds its processes' environment from nothing, every platform pointed at a mock", () => {
    const env = loadTestEnv({ databaseUrl: local, directUrl: local, urls });
    const addresses = Object.entries(env).filter(([name]) => /_URL$/.test(name));
    for (const [name, value] of addresses) {
      expect(value, name).toMatch(/^(postgresql:\/\/app:app@localhost|http:\/\/127\.0\.0\.1)/);
    }
    expect(addresses.map(([name]) => name).sort()).toEqual([
      "DATABASE_URL",
      "DIRECT_URL",
      "GADS_API_BASE_URL",
      "GOOGLE_OAUTH_TOKEN_URL",
      "HUBSPOT_API_BASE_URL",
      "HUBSPOT_OAUTH_TOKEN_URL",
      "META_GRAPH_BASE_URL",
    ]);
  });

  it("measures the busiest sliding window of the requests that arrived", () => {
    const times = [0, 10, 999, 1_000, 1_001, 5_000];
    expect(maxInWindow(times, 1_000)).toBe(4);
    expect(maxInWindow(times, 10_000)).toBe(6);
    let at = 0;
    const pace = createPace(() => at);
    pace.arrived();
    pace.asked(10_000);
    for (at of [200, 9_000, 10_001]) pace.arrived();
    expect(pace.measure()).toMatchObject({ requests: 4, duringAskedWait: 1 });
  });

  it("reads its arguments, with at most four worker processes", () => {
    expect(parseLoadArgs(["load", "--events", "50000", "--seed", "1"])).toMatchObject({
      events: 50_000,
      seed: 1,
      workers: 4,
      faults: true,
      hubspotBudget: "1000/1000",
      retryAfter: 10,
    });
    expect(() => parseLoadArgs(["load", "--events", "5", "--seed", "1", "--workers", "5"])).toThrow(
      /workers/,
    );
    expect(() => parseLoadArgs(["load", "--seed", "1"])).toThrow(/events/);
  });
});

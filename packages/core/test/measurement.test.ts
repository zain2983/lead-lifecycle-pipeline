import { describe, expect, it } from "vitest";
import { CONVERSION_ACTIONS, type ConversionActionName } from "../src/events.ts";
import { MEASUREMENT, MEASUREMENT_VERSION, PLATFORM_MEASUREMENT } from "../src/measurement.ts";
import { AD_DESTINATIONS, type RoutingFacts, routeToDestination } from "../src/routing.ts";
import { conversionValue, type SiteVertical } from "../src/signals.ts";

const ACTIONS = Object.keys(CONVERSION_ACTIONS) as ConversionActionName[];
const now = new Date("2026-11-20T12:00:00Z");

/** Facts every other rule lets through, as a website event, so only the measurement guard can object. */
const facts = (action: ConversionActionName): RoutingFacts => ({
  site: { sensitive: false },
  action,
  destinationConfigured: true,
  websiteEvent: true,
  eventTime: new Date(now.getTime() - 3_600_000),
  now,
  clickIds: {
    gclid: "synthetic-gclid-1",
    fbclid: "synthetic-fbclid-1",
    msclkid: "synthetic-msclkid-1",
    ttclid: "synthetic-ttclid-1",
  },
  clickAt: new Date(now.getTime() - 86_400_000),
  consent: { adUserData: "granted", adPersonalization: "granted", gpc: false },
  hasClientIp: false,
});

describe(MEASUREMENT_VERSION, () => {
  it("has an entry, or a reason for not sending, for every action at every destination", () => {
    for (const destination of AD_DESTINATIONS) {
      expect(Object.keys(MEASUREMENT[destination]).sort(), destination).toEqual(
        [...ACTIONS].sort(),
      );
      for (const action of ACTIONS) {
        const plan = MEASUREMENT[destination][action];
        const name = `${destination} ${action}`;
        expect((plan.sent ? plan.why : plan.reason).length, name).toBeGreaterThan(20);
      }
    }
  });

  it("gives every platform a window, a volume figure and its sources", () => {
    for (const destination of AD_DESTINATIONS) {
      const platform = PLATFORM_MEASUREMENT[destination];
      expect(platform.window.clickDays).toBeGreaterThan(0);
      expect(platform.volume.conversions).toBeGreaterThan(0);
      expect(platform.sources.length).toBeGreaterThan(0);
      for (const source of platform.sources) expect(source.url).toMatch(/^https:\/\//);
    }
  });

  it("has a value rule that agrees with the value table", () => {
    const verticals: SiteVertical[] = ["b2b_saas", "rehab", "clinic", "local_services"];
    for (const destination of AD_DESTINATIONS) {
      for (const action of ACTIONS) {
        const plan = MEASUREMENT[destination][action];
        if (!plan.sent) continue;
        for (const vertical of verticals) {
          // `admit` is the rehab funnel's last stage, `closed_won` everyone else's.
          if (action === (vertical === "rehab" ? "closed_won" : "admit")) continue;
          const base = { vertical, sensitive: vertical === "rehab", action };
          const without = conversionValue(base);
          const withDeal = conversionValue({ ...base, dealAmount: 1234 });
          if (plan.value === "fixed_table") {
            expect(without, `${vertical} ${action}`).not.toBeNull();
            expect(withDeal).toBe(without);
          } else {
            expect(plan.value).toBe("deal_amount");
            expect(without).toBeNull();
            expect(withDeal).toBe(1234);
          }
        }
      }
    }
  });

  it("counts a once-per-lead action once", () => {
    for (const destination of AD_DESTINATIONS) {
      for (const action of ACTIONS) {
        const plan = MEASUREMENT[destination][action];
        if (plan.sent && !CONVERSION_ACTIONS[action].repeatable) {
          expect(plan.counting, `${destination} ${action}`).toBe("one");
        }
      }
    }
  });

  it("makes only a person's sales outcome primary where stages can bid", () => {
    for (const destination of ["google", "microsoft"] as const) {
      const primary = ACTIONS.filter((action) => {
        const plan = MEASUREMENT[destination][action];
        return plan.sent && plan.role === "primary";
      });
      expect(primary).toEqual(["sql_accepted", "verified"]);
      for (const action of primary) expect(CONVERSION_ACTIONS[action].primaryEligible).toBe(true);
    }
  });

  it("is enforced by routing: an action marked not sent is withheld, every other is sent", () => {
    for (const destination of AD_DESTINATIONS) {
      for (const action of ACTIONS) {
        const decision = routeToDestination(destination, facts(action));
        const outcome = decision.outcome === "withhold" ? decision.reason : decision.outcome;
        expect(outcome, `${destination} ${action}`).toBe(
          MEASUREMENT[destination][action].sent ? "send" : "measurement_not_sent",
        );
      }
    }
  });
});

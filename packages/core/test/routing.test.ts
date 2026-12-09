import { describe, expect, it } from "vitest";
import {
  clickIdsFromUrl,
  NO_CONSENT_RECORD,
  ROUTING_RULE_VERSION,
  type RoutingFacts,
  resolveClickIds,
  routeToDestination,
} from "../src/routing.ts";
import { conversionValue, platformEventName } from "../src/signals.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date("2026-11-20T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

const facts = (over: Partial<RoutingFacts> = {}): RoutingFacts => ({
  site: { sensitive: false },
  action: "lead",
  destinationConfigured: true,
  websiteEvent: false,
  eventTime: ago(HOUR),
  now,
  clickIds: { gclid: "synthetic-gclid-1", fbclid: "synthetic-fbclid-1" },
  clickAt: ago(2 * DAY),
  consent: { adUserData: "granted", adPersonalization: "granted", gpc: false },
  hasClientIp: false,
  ...over,
});

const reason = (destination: "google" | "meta", over: Partial<RoutingFacts> = {}) => {
  const decision = routeToDestination(destination, facts(over));
  return decision.outcome === "send" ? "send" : decision.reason;
};

describe("routeToDestination (ADR 0005, routing-5)", () => {
  it("says a missing click ID was not kept, where advertising was refused or GPC was on", () => {
    expect(ROUTING_RULE_VERSION).toBe("routing-5");
    const refused = { clickIdsNotKept: true };
    for (const clickIds of [{}, { msclkid: "another-platform" }]) {
      expect(reason("google", { ...refused, clickIds })).toBe("click_ids_not_kept");
    }
    // Only an unconfigured destination comes before it.
    expect(reason("google", { ...refused, clickIds: {}, destinationConfigured: false })).toBe(
      "destination_not_configured",
    );
    expect(
      reason("meta", {
        ...refused,
        clickIds: {},
        site: { sensitive: true },
        websiteEvent: true,
        repeatSubmission: true,
        consent: NO_CONSENT_RECORD,
      }),
    ).toBe("click_ids_not_kept");
    // A click ID that is held (from an earlier visit or the CRM) is judged by the other rules.
    expect(reason("google", { ...refused, consent: NO_CONSENT_RECORD })).toBe(
      "consent_unspecified",
    );
  });

  it("sends to both when both click IDs and consent are there, and records the rule version", () => {
    for (const destination of ["google", "meta"] as const) {
      expect(routeToDestination(destination, facts())).toMatchObject({
        destination,
        outcome: "send",
        ruleVersion: ROUTING_RULE_VERSION,
        limitedDataUse: false,
      });
    }
  });

  it("claims only on a platform's own click ID (R2, R5)", () => {
    expect(reason("google", { clickIds: { fbclid: "x" } })).toBe("no_own_click_id");
    expect(reason("meta", { clickIds: { gclid: "x" } })).toBe("no_own_click_id");
    expect(reason("google", { clickIds: { msclkid: "x" } })).toBe("no_own_click_id");
    expect(reason("google", { clickIds: {} })).toBe("no_click_id");
    expect(reason("meta", { clickIds: { gclid: " " } })).toBe("no_click_id");
    expect(reason("google", { clickIds: { wbraid: "x" } })).toBe("send");
    expect(reason("meta", { clickIds: { fbc: "fb.1.1.x" } })).toBe("send");
  });

  it("withholds without granted ad_user_data (R3), and no record is unspecified", () => {
    for (const destination of ["google", "meta"] as const) {
      expect(
        reason(destination, {
          consent: { adUserData: "denied", adPersonalization: "granted", gpc: false },
        }),
      ).toBe("consent_denied");
      expect(reason(destination, { consent: NO_CONSENT_RECORD })).toBe("consent_unspecified");
    }
  });

  it("withholds a GPC event from Meta without an IP, and denies Google personalisation (R4)", () => {
    const consent = {
      adUserData: "granted",
      adPersonalization: "granted",
      gpc: true,
    } as const;
    expect(reason("meta", { consent })).toBe("gpc_no_location");
    expect(routeToDestination("meta", facts({ consent, hasClientIp: true }))).toMatchObject({
      outcome: "send",
      limitedDataUse: true,
    });
    expect(routeToDestination("google", facts({ consent }))).toMatchObject({
      outcome: "send",
      limitedDataUse: false,
      consent: { adUserData: "granted", adPersonalization: "denied" },
    });
  });

  it("withholds a repeat submission, after the click rules and before consent (R10)", () => {
    for (const destination of ["google", "meta"] as const) {
      const repeat = { websiteEvent: true, repeatSubmission: true };
      expect(reason(destination, repeat)).toBe("repeat_submission");
      expect(reason(destination, { ...repeat, consent: NO_CONSENT_RECORD })).toBe(
        "repeat_submission",
      );
      expect(reason(destination, { ...repeat, clickIds: {} })).toBe("no_click_id");
    }
  });

  it("sends Google a sensitive site's click only where the site switched it on (R6)", () => {
    for (const routingConfig of [
      undefined,
      {},
      { sensitiveGoogleOffline: "off" },
      { sensitiveGoogleOffline: true },
    ]) {
      const site = { sensitive: true, routingConfig };
      expect(reason("google", { site })).toBe("sensitive_google_offline_off");
      expect(reason("meta", { site })).toBe("send");
      expect(reason("google", { site, clickIds: {} })).toBe("no_click_id");
    }
    const on = { sensitive: true, routingConfig: { sensitiveGoogleOffline: "click_id_only" } };
    expect(reason("google", { site: on })).toBe("send");
    expect(reason("google", { site: { sensitive: false, routingConfig: {} } })).toBe("send");
  });

  it("never sends a sensitive website event to Meta, nor an LDU event from a sensitive site (R6)", () => {
    expect(reason("meta", { site: { sensitive: true }, websiteEvent: true })).toBe(
      "sensitive_website_event",
    );
    expect(reason("meta", { site: { sensitive: true } })).toBe("send");
    expect(
      reason("meta", {
        site: { sensitive: true },
        hasClientIp: true,
        consent: { adUserData: "granted", adPersonalization: "granted", gpc: true },
      }),
    ).toBe("gpc_no_location");
  });

  it("applies the age limits (R8)", () => {
    expect(reason("meta", { eventTime: ago(7 * DAY + 1) })).toBe("too_old");
    expect(reason("meta", { eventTime: ago(7 * DAY - 1) })).toBe("send");
    expect(reason("google", { clickAt: ago(91 * DAY) })).toBe("click_expired");
    expect(reason("google", { clickAt: null, clickNotAfter: ago(91 * DAY) })).toBe("click_expired");
    expect(reason("google", { clickAt: ago(HOUR), eventTime: ago(2 * HOUR) })).toBe(
      "event_before_click",
    );
    // An upper bound can't prove the order.
    expect(
      reason("google", { clickAt: null, clickNotAfter: ago(7 * HOUR), eventTime: ago(8 * HOUR) }),
    ).toBe("send");
  });

  it("makes a young click and a future event wait, without changing the event time", () => {
    expect(
      routeToDestination("google", facts({ clickAt: ago(5 * HOUR), eventTime: ago(0) })),
    ).toMatchObject({
      outcome: "wait",
      reason: "click_too_recent",
      until: new Date(now.getTime() + HOUR),
    });
    expect(reason("meta", { clickAt: ago(HOUR) })).toBe("send");
    const eventTime = new Date(now.getTime() + HOUR);
    expect(routeToDestination("meta", facts({ eventTime }))).toMatchObject({
      outcome: "wait",
      reason: "event_in_future",
      until: eventTime,
    });
  });

  it("gives exactly one reason, in the documented order", () => {
    const everything: Partial<RoutingFacts> = {
      destinationConfigured: false,
      site: { sensitive: true },
      websiteEvent: true,
      clickIds: {},
      consent: NO_CONSENT_RECORD,
      eventTime: ago(30 * DAY),
    };
    expect(reason("meta", everything)).toBe("destination_not_configured");
    expect(reason("meta", { ...everything, destinationConfigured: true })).toBe("no_click_id");
    const clicked = { ...everything, destinationConfigured: true, clickIds: { fbc: "x" } };
    expect(reason("meta", clicked)).toBe("sensitive_website_event");
    expect(reason("meta", { ...clicked, websiteEvent: false })).toBe("consent_unspecified");
  });
});

describe("click IDs (R1)", () => {
  it("reads the record, then the session, then the landing URL, and only fills gaps", () => {
    expect(
      resolveClickIds(
        { gclid: "record", fbclid: "" },
        { gclid: "session", fbclid: "AbC" },
        clickIdsFromUrl("https://a.example.com/?gclid=url&wbraid=W&fbclid=zzz"),
      ),
    ).toEqual({ gclid: "record", fbclid: "AbC", wbraid: "W" });
    expect(clickIdsFromUrl("not a url")).toEqual({});
  });
});

describe("names and values (signal design)", () => {
  it("uses neutral names on a sensitive site", () => {
    expect(platformEventName("meta", "admit", true)).toBe("stage_5");
    expect(platformEventName("meta", "lead", true)).toBe("Lead");
    expect(platformEventName("google", "verified", true)).toBe("synthetic_stage_3");
    expect(platformEventName("google", "sql_accepted", false)).toBe("synthetic_sql_accepted");
    expect(platformEventName("meta", "mql", false)).toBe("mql");
  });

  it("uses the table values, and a deal amount only for a non-sensitive won deal", () => {
    expect(
      conversionValue({ vertical: "b2b_saas", sensitive: false, action: "sql_accepted" }),
    ).toBe(520);
    expect(
      conversionValue({
        vertical: "b2b_saas",
        sensitive: false,
        action: "closed_won",
        dealAmount: 2400,
      }),
    ).toBe(2400);
    expect(
      conversionValue({ vertical: "b2b_saas", sensitive: false, action: "closed_won" }),
    ).toBeNull();
    expect(
      conversionValue({ vertical: "rehab", sensitive: true, action: "admit", dealAmount: 9000 }),
    ).toBe(400);
  });
});

describe("Microsoft and TikTok (ADR 0016)", () => {
  const clicks = { msclkid: "synthetic-msclkid-1", ttclid: "synthetic-ttclid-1" };
  const route = (destination: "microsoft" | "tiktok", over: Partial<RoutingFacts> = {}) => {
    const decision = routeToDestination(destination, facts({ clickIds: clicks, ...over }));
    return decision.outcome === "send" ? "send" : decision.reason;
  };
  const web = { websiteEvent: true };
  const sensitive = { site: { sensitive: true } };
  const on = {
    site: { sensitive: true, routingConfig: { sensitiveMicrosoftOffline: "click_id_only" } },
  };

  it("claims only on its own click ID", () => {
    expect(route("microsoft")).toBe("send");
    expect(route("tiktok", web)).toBe("send");
    for (const destination of ["microsoft", "tiktok"] as const) {
      expect(route(destination, { ...web, clickIds: { gclid: "x" } })).toBe("no_own_click_id");
      expect(route(destination, { ...web, clickIds: {} })).toBe("no_click_id");
      expect(route(destination, { ...web, destinationConfigured: false })).toBe(
        "destination_not_configured",
      );
    }
  });

  it("sends TikTok the website lead only", () => {
    expect(route("tiktok")).toBe("crm_stage_unsupported");
  });

  it("applies consent and repeat as everywhere", () => {
    const denied = { adUserData: "denied", adPersonalization: "denied", gpc: false } as const;
    for (const destination of ["microsoft", "tiktok"] as const) {
      expect(route(destination, { ...web, consent: denied })).toBe("consent_denied");
      expect(route(destination, { ...web, consent: NO_CONSENT_RECORD })).toBe(
        "consent_unspecified",
      );
      expect(route(destination, { ...web, repeatSubmission: true })).toBe("repeat_submission");
    }
  });

  it("withholds a sensitive site unless Microsoft is switched on, and TikTok always", () => {
    expect(route("microsoft", sensitive)).toBe("sensitive_microsoft_offline_off");
    expect(route("microsoft", on)).toBe("send");
    // Google's switch says nothing about Microsoft.
    expect(
      route("microsoft", {
        site: { sensitive: true, routingConfig: { sensitiveGoogleOffline: "click_id_only" } },
      }),
    ).toBe("sensitive_microsoft_offline_off");
    expect(route("tiktok", { ...on, ...web })).toBe("sensitive_website_event");
    expect(route("tiktok", on)).toBe("crm_stage_unsupported");
  });

  it("withholds under Global Privacy Control, by name", () => {
    const consent = { adUserData: "granted", adPersonalization: "granted", gpc: true } as const;
    expect(route("microsoft", { consent })).toBe("gpc_opt_out");
    expect(route("tiktok", { ...web, consent, hasClientIp: true })).toBe("gpc_no_location");
  });

  it("keeps each platform's time limits", () => {
    expect(route("microsoft", { eventTime: ago(91 * DAY), clickAt: ago(92 * DAY) })).toBe(
      "too_old",
    );
    expect(route("microsoft", { clickAt: ago(91 * DAY) })).toBe("click_expired");
    expect(route("microsoft", { eventTime: ago(2 * DAY), clickAt: ago(DAY) })).toBe(
      "event_before_click",
    );
    const young = routeToDestination(
      "microsoft",
      facts({ clickIds: clicks, eventTime: ago(0), clickAt: ago(HOUR) }),
    );
    expect(young).toMatchObject({
      outcome: "wait",
      reason: "click_too_recent",
      until: new Date(ago(HOUR).getTime() + 5 * HOUR),
    });
    expect(route("tiktok", { ...web, eventTime: ago(8 * DAY) })).toBe("too_old");
    expect(route("tiktok", { ...web, eventTime: ago(6 * DAY) })).toBe("send");
  });
});

import type { ConversionActionName } from "./events.ts";
import type { AdDestinationName } from "./routing.ts";

/**
 * How each ad platform should be set up to measure each conversion action (docs/adr/0021-measurement-plan.md,
 * docs/measurement-plan.md). Routing refuses to send what is marked `sent: false`, and
 * `pnpm ops measurement` compares the ledger with the rest. Nothing here changes an ad account: a person
 * does that.
 *
 * Any change to an entry is a new version. A change to which actions are sent also changes routing, so it
 * needs a new `ROUTING_RULE_VERSION`.
 */
export const MEASUREMENT_VERSION = "measurement-1";

/**
 * - `fixed_table`: the value of `conversionValue` (signals.ts) for the site and stage.
 * - `deal_amount`: the CRM record's amount; no amount means no value. A sensitive site sends none.
 * - `none`: no value goes out.
 */
export type ValueRule = "fixed_table" | "deal_amount" | "none";

/** Conversions counted per ad click: only one, or every one. */
export type Counting = "one" | "every";

export interface PlatformSource {
  url: string;
  /** The day the page was read. */
  read: string;
}

export interface AttributionWindow {
  /** What to set. */
  clickDays: number;
  /** Null: nothing to set, because what we send can't be attributed to a view. */
  viewDays: number | null;
  note: string;
}

/** The platform's own guidance on how many conversions its bidding needs. */
export interface VolumeGuidance {
  conversions: number;
  /** The period the platform names. Null: it names none, so the report counts its whole window. */
  days: number | null;
  /** What the platform counts over. The report pools every site, so it can only prove "too few". */
  scope: "account" | "ad set" | "campaign";
  basis: string;
}

export interface PlatformMeasurement {
  window: AttributionWindow;
  volume: VolumeGuidance;
  /** Where the counting choice is made on this platform. */
  countingSetting: string;
  sources: readonly PlatformSource[];
  /** What no page or live check confirms. */
  unverified: readonly string[];
}

const READ = "2026-12-01";
const page = (url: string): PlatformSource => ({ url, read: READ });

export const PLATFORM_MEASUREMENT: Record<AdDestinationName, PlatformMeasurement> = {
  google: {
    window: {
      clickDays: 90,
      viewDays: null,
      note: "Click-through window of each imported action: 1 to 90 days, default 30. We upload click IDs only, so there is no view to attribute.",
    },
    volume: {
      conversions: 15,
      days: 30,
      scope: "account",
      basis:
        "Lead-generation best practice: at least 15 conversions in the last 30 days at the account level, ideally within 7 days of the ad interaction.",
    },
    countingSetting:
      "The action's Count setting (One or Every). Imported actions default to Every, so One must be set by hand.",
    sources: [
      page("https://support.google.com/google-ads/answer/13489421"),
      page("https://support.google.com/google-ads/answer/3123169"),
      page("https://support.google.com/google-ads/answer/3438531"),
    ],
    unverified: [],
  },
  meta: {
    window: {
      clickDays: 7,
      viewDays: 1,
      note: "The ad set's attribution setting. 7-day click and 1-day view is the default; click can be 1 or 7 days. A 1-day engage-through option exists too.",
    },
    volume: {
      conversions: 50,
      days: 7,
      scope: "ad set",
      basis:
        "An ad set usually leaves the learning phase after about 50 results in the week after its last significant edit.",
    },
    countingSetting:
      "No per-event counting setting was found. The pipeline sends one event ID per conversion.",
    sources: [
      page("https://www.facebook.com/business/help/112167992830700"),
      page("https://www.facebook.com/business/help/460276478298895"),
      page("https://www.facebook.com/business/help/1997130013754737"),
    ],
    unverified: [
      "Whether an advertiser can choose to count one or every conversion per click.",
      "Which click definition an account has: Meta says some accounts still use the earlier one.",
    ],
  },
  microsoft: {
    window: {
      clickDays: 90,
      viewDays: null,
      note: "The offline conversion goal's window: 1 minute to 90 days. We upload click IDs only, so there is no view to attribute.",
    },
    volume: {
      conversions: 30,
      days: 30,
      scope: "campaign",
      basis:
        "Maximize Conversions, Target CPA and Target ROAS stop optimising a campaign's bids below 30 conversions over any 30-day period.",
    },
    countingSetting:
      "The goal's Count Type: Unique (one per click) or All. All is the default, so Unique must be set by hand.",
    sources: [
      page("https://learn.microsoft.com/en-us/advertising/guides/budget-bid-strategies"),
      page("https://learn.microsoft.com/en-us/advertising/bulk-service/offline-conversion-goal"),
    ],
    unverified: ["The goal's default conversion window (the pages read give only the range)."],
  },
  tiktok: {
    window: {
      clickDays: 7,
      viewDays: 1,
      note: "Set on the ad group and fixed once it is published: click 1, 7, 14 or 28 days; view off, 1 or 7 days.",
    },
    volume: {
      conversions: 25,
      days: null,
      scope: "campaign",
      basis:
        "Volatility typically starts to decline after about 25 campaign results or 7 days of the learning phase. This is a stability marker, not a stated minimum.",
    },
    countingSetting: "The ad group's Event count: Once or Every, fixed once published.",
    sources: [
      page("https://ads.tiktok.com/resources/help/article/learning-phase"),
      page(
        "https://ads.tiktok.com/resources/help/article/attribution-settings-at-the-ad-group-level",
      ),
      page(
        "https://ads.tiktok.com/business/en-US/blog/flexible-attribution-windows-campaign-measurement",
      ),
    ],
    unverified: [
      "The current default window: 7-day click and 1-day view comes from a June 2022 announcement.",
      "A minimum conversion volume within a stated period.",
      "That Once is offered for a website lead event (the page names it for app installs and non-purchase app events).",
    ],
  },
};

/**
 * `primary` is the account setting to aim for: the one action of a goal that bids, once it passes the volume
 * and delay checks (until then it stays secondary, like everything new). It is not the ledger's `tier`.
 */
export type ActionMeasurement =
  | {
      sent: true;
      role: "primary" | "secondary";
      why: string;
      value: ValueRule;
      counting: Counting;
    }
  | { sent: false; reason: string };

const send = (
  role: "primary" | "secondary",
  value: ValueRule,
  counting: Counting,
  why: string,
): ActionMeasurement => ({ sent: true, role, value, counting, why });
const notSent = (reason: string): ActionMeasurement => ({ sent: false, reason });

/** Google's and Microsoft's offline stage actions share one plan. */
const SEARCH: Record<ConversionActionName, ActionMeasurement> = {
  lead: send(
    "secondary",
    "fixed_table",
    "one",
    "The most frequent and earliest signal: the one to optimise for while no sales stage has enough volume. A form isn't a sales outcome.",
  ),
  call: send(
    "secondary",
    "fixed_table",
    "one",
    "A call isn't a sales outcome, and call tracking isn't built. A repeat caller counts once.",
  ),
  mql: send(
    "secondary",
    "fixed_table",
    "one",
    "An agent's approved label can record it, and an agent never sets what bids.",
  ),
  qualified_call: send(
    "secondary",
    "fixed_table",
    "one",
    "An agent's approved label can record it, and an agent never sets what bids.",
  ),
  sql_accepted: send(
    "primary",
    "fixed_table",
    "one",
    "A person's sales outcome, early enough to arrive often and soon after the click.",
  ),
  verified: send(
    "primary",
    "fixed_table",
    "one",
    "A person's sales outcome, early enough to arrive often and soon after the click.",
  ),
  showed: send(
    "secondary",
    "fixed_table",
    "every",
    "Deeper and rarer. Promote it instead of the earlier stage once it passes both checks.",
  ),
  closed_won: send(
    "secondary",
    "deal_amount",
    "every",
    "Closest to revenue, usually too rare and too late to learn from. Promote it once it passes both checks.",
  ),
  admit: send(
    "secondary",
    "fixed_table",
    "every",
    "Closest to revenue, usually too rare and too late to learn from. Promote it once it passes both checks.",
  ),
};

const META_STAGE =
  "A website lead's CRM stage is a measurement signal: Meta's CRM-stage optimisation is for its Lead Ads, so it isn't what bids.";
const metaStage = (value: ValueRule, counting: Counting) =>
  send("secondary", value, counting, META_STAGE);

const TIKTOK_STAGE =
  "TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016).";

export const MEASUREMENT: Record<
  AdDestinationName,
  Record<ConversionActionName, ActionMeasurement>
> = {
  google: SEARCH,
  microsoft: SEARCH,
  meta: {
    lead: send(
      "primary",
      "fixed_table",
      "one",
      "The website event, and the only one here that can reasonably bid. A sensitive site sends no website event, so nothing is primary for it.",
    ),
    call: metaStage("fixed_table", "one"),
    mql: metaStage("fixed_table", "one"),
    qualified_call: metaStage("fixed_table", "one"),
    sql_accepted: metaStage("fixed_table", "one"),
    verified: metaStage("fixed_table", "one"),
    showed: metaStage("fixed_table", "every"),
    closed_won: metaStage("deal_amount", "every"),
    admit: metaStage("fixed_table", "every"),
  },
  tiktok: {
    lead: send(
      "primary",
      "fixed_table",
      "one",
      "The website lead is the only event sent to TikTok. A sensitive site sends none.",
    ),
    call: notSent("A phone call isn't a web event, and only web events are built for TikTok."),
    mql: notSent(TIKTOK_STAGE),
    qualified_call: notSent(TIKTOK_STAGE),
    sql_accepted: notSent(TIKTOK_STAGE),
    verified: notSent(TIKTOK_STAGE),
    showed: notSent(TIKTOK_STAGE),
    closed_won: notSent(TIKTOK_STAGE),
    admit: notSent(TIKTOK_STAGE),
  },
};

# 0021. The measurement plan: what each platform should optimise for, checked against the ledger

- **Status:** accepted for building offline. **No ad account exists, nothing was set in a platform, and no number
  here has been checked against one**
- **Date:** 2026-12-01. Platform pages read the same day
- **Versions:** `measurement-1` (`packages/core/src/measurement.ts`); routing `routing-4` when accepted (`routing-5` since 2026-12-09, ADR 0005, R11); values `signal-1`

## Context

The pipeline sends correct conversions. Nothing said which action each platform should bid on, how it should count
and attribute it, whether there is enough volume to learn from, or whether conversions arrive inside the window.
[Signal design](../signal-design.md) set the principles for Google; this makes them a plan per platform, as code,
with a read-only check.

## Decision

### One versioned config

`measurement-1` holds, for each destination, its attribution window, volume guidance, counting setting, sources and
unconfirmed points; and for each destination and action either `sent` with a role, value rule, counting and reason,
or `not_sent` with a reason. A test fails if an action in the taxonomy lacks an entry for any destination.

- **Role is the account setting to aim for, not the ledger's `tier`.** A `primary` action still starts as secondary
  in the account and is promoted by a person when it passes the checks
  ([signal design, section 5](../signal-design.md)).
- **Google and Microsoft:** `sql_accepted` (rehab: `verified`). Deeper stages replace it once they pass both the
  volume and the delay check; until it passes, optimise for the website `lead`.
- **Meta:** the website `lead`. CRM stages are measurement signals: Meta's CRM-stage optimisation is for its Lead
  Ads and its payload isn't for website leads (signal design, section 3). A sensitive site sends no website event,
  so it has nothing to bid on at Meta.
- **TikTok:** the website `lead`, the only action sent ([ADR 0016](0016-microsoft-ads-and-tiktok.md)).
- **Values** come from `conversionValue` (`signal-1`): the fixed table, except `closed_won`, which is the deal
  amount (none on a sensitive site).
- **Counting:** once-per-lead actions and calls count `one`; `showed`, `closed_won` and `admit` count `every`,
  because the pipeline makes one event per deal. Google imports default to Every and Microsoft goals to All, so
  `one` has to be set by hand.

### The platform numbers

| Platform  | Window we plan (click / view) | Volume guidance                                    | Counted over |
| --------- | ----------------------------- | -------------------------------------------------- | ------------ |
| Google    | 90 d / not applicable         | at least 15 in 30 days, ideally within 7 days      | account      |
| Meta      | 7 d / 1 d (the default)       | about 50 results in the week after the last edit   | ad set       |
| Microsoft | 90 d / not applicable         | below 30 in any 30 days, automated bidding stops   | campaign     |
| TikTok    | 7 d / 1 d                     | volatility declines after about 25 results (below) | campaign     |

- **Google.** [15 in 30 days, 7 days](https://support.google.com/google-ads/answer/13489421) is lead-generation best
  practice, not a hard gate. [Click windows](https://support.google.com/google-ads/answer/3123169) run 1 to 90 days,
  default 30. [Counting](https://support.google.com/google-ads/answer/3438531): imported actions default to Every.
- **Meta.** [Learning phase](https://www.facebook.com/business/help/112167992830700): about 50 results in the week
  after the last significant edit. [Attribution settings](https://www.facebook.com/business/help/460276478298895):
  click 1 or 7 days, view 1 day, engage-through 1 day;
  [7-day click or 1-day view is the default](https://www.facebook.com/business/help/1997130013754737).
  **UNVERIFIED:** a counting setting; which click definition an account has.
- **Microsoft.** [Bid strategies](https://learn.microsoft.com/en-us/advertising/guides/budget-bid-strategies):
  Maximize Conversions, Target CPA and Target ROAS stop optimising below 30 conversions over any 30-day period.
  [Offline goals](https://learn.microsoft.com/en-us/advertising/bulk-service/offline-conversion-goal): window 1
  minute to 90 days; Count Type All (default) or Unique. **UNVERIFIED:** the default window.
- **TikTok.** [Learning phase](https://ads.tiktok.com/resources/help/article/learning-phase): "volatility starts to
  decline after about 25 campaign results or 7 days". That is not a minimum and names no period for the 25, so the
  report counts its whole window. [Windows](https://ads.tiktok.com/resources/help/article/attribution-settings-at-the-ad-group-level):
  click 1, 7, 14 or 28 days, view off, 1 or 7; event count Once or Every. The default comes from a
  [June 2022 announcement](https://ads.tiktok.com/business/en-US/blog/flexible-attribution-windows-campaign-measurement).
  **UNVERIFIED:** the current default; a minimum volume; Once for a website lead.

"Not applicable" for a view window: we upload click IDs only to Google and Microsoft, so we plan no view
attribution. That is our reading, not a platform statement.

### Routing guard (`routing-4`)

Routing withholds an action the plan marks `not_sent` for a destination, with reason `measurement_not_sent`. It
runs after destination, click ID, sensitive mode and TikTok's `crm_stage_unsupported`, and before repeat, consent,
GPC and timing, so a more specific reason is kept. Under `measurement-1` the only unsent entries are TikTok's, which
earlier rules already withhold: **no decision changes today.** The guard is for the next change to the plan.

### `pnpm ops measurement`

Read-only, from the ledger, per destination and action (`@repo/reconciliation`):

| Flag                    | When                                                                 |
| ----------------------- | -------------------------------------------------------------------- |
| `primary_no_sends`      | a primary action had no request in the window                        |
| `too_few_to_optimise`   | a primary action's accepted conversions are below the guidance       |
| `value_mismatch`        | a sent value or currency differs from the rule                       |
| `late_for_window`       | a conversion came later after its click than the plan's click window |
| `sent_despite_not_sent` | a request left for an action the plan never sends                    |

Secondary actions show their volume but aren't flagged for it: nothing bids on them. Match-quality coverage
(own click ID; email or phone) is shown beside each.

## What the check can't see

- **The ad account.** Whether primary, counting and windows are really set as planned.
- **Campaigns and ad sets.** Counts pool every site. Below the guidance is certainly too few; at or above it proves
  nothing for one campaign.
- **Platform attribution.** `accepted` is the platform's answer to a request, not an attributed conversion. A test
  event or a fake's answer trains nothing.
- **The click time** is one per conversion (Google's where known, then Meta's, Microsoft's, TikTok's). A lead with
  two platforms' clicks is timed by the first. Conversions with no click time are counted apart.
- **Deal amounts** are compared with the one stored on the conversion; the CRM isn't read again. A correction's new
  total is not checked.

## Consequences

- A change to an entry is a new `measurement-N`; a change to what is sent is also a new routing version.
- Platform pages change. Re-read them before spend; the dates are in the config.
- New decisions carry the current version (`routing-5` since 2026-12-09). Earlier rows keep the version that made them.

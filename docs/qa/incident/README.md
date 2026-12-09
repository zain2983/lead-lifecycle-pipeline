# Simulated incident: a redirect drops the ad click

**This is a rehearsal.** The traffic is made up. HubSpot, Meta, Google and Slack are local fakes. Nothing was
sent to any real service. The numbers come from one run of `apps/worker/test/incident.test.ts`; the files
behind them are in [`docs/evidence/phase-13/incident`](../../evidence/phase-13/incident). That run was under
`routing-1`. Since `routing-5` (ADR 0005, R11) a refusing visitor's conversion with no click ID counts as
`click_ids_not_kept`, so a run today shows a lower `no_click_id` share on the broken days; the alert still fires.

Words used here:

- **Click ID**: the code an ad platform adds to the address when someone clicks an ad (`gclid` from Google,
  `fbclid` from Meta). Without it, a later sale can't be credited to that click.
- **Redirect**: a hop between the ad and the landing page.
- **Reconciliation**: the daily count of every record, with a reason for each one that didn't get through.

## What happened

| Day (2026) | State      | Conversions with no click ID (per platform) | Alert           |
| ---------- | ---------- | ------------------------------------------- | --------------- |
| 11-23      | healthy    | 4 of 23                                     | none            |
| 11-24      | healthy    | 2 of 19                                     | none            |
| 11-25      | healthy    | 2 of 18                                     | none            |
| 11-26      | **broken** | **17 of 17**                                | Google and Meta |
| 11-27      | **broken** | **24 of 24**                                | Google and Meta |
| 11-28      | fixed      | 1 of 23                                     | none            |
| 11-29      | fixed      | 5 of 20                                     | none            |

The unexplained gap was 0 on every day. Nothing went missing without a reason: the reason changed.

## 1. The injection

The ad link's redirect started forwarding the path only: `/go?gclid=…` answered with `/lp`. This is the
broken-install page `/go/broken` from Phase 9. The fixed one is `/go/fixed`.

## 2. The alert

The reconciliation for 11-26 fired this message (to the fake Slack):

> **no_click_id for google: 17 of 17 (100%), 2026-11-26.** No ad click ID was captured, so no platform can be
> told. What to do: A sudden rise means capture broke: run the install checks.

The same for Meta. The rule: more than 40% of conversions, and at least 5, have no click ID. The three healthy
days before ran at 11% to 17%.

**Detection time:** up to one day. The job runs daily, after the day ends.

## 3. The incident update

Sent after the first broken day. Plain words, one screen.

> **Tracking incident: ad clicks are not being recorded. Update 1.**
>
> **Status:** open. **Spend advice:** do not raise budgets or change bid targets until this is verified fixed.
>
> **What is wrong.** Since 11-26, visitors from ads arrive on the landing page without the ad's click ID. No
> conversion from those visits can be reported to Google or Meta.
>
> **Root cause (confirmed).** The redirect between the ad and the landing page drops everything after `?` in
> the address.
>
> **Evidence.**
>
> - Server log: on 11-26, 22 of 22 ad visits were redirected without the query. On 11-23 to 11-25: 0 of 78.
> - Leads with a click ID on the main site: 12 of 14 on 11-25, 0 of 8 on 11-26.
> - Reconciliation for 11-26: 17 of 17 conversions excluded as `no_click_id`. Unexplained gap 0.
> - Record trace: each sampled record first breaks at "Click ID captured".
>
> **Not affected.** Leads still arrive in HubSpot. Sales stages still record.
>
> **Risk.**
>
> - _Confirmed:_ conversions from affected visits are not sent. The click ID isn't on the lead, the visit or
>   the CRM contact, so the pipeline cannot send them later.
> - _Suspected:_ automated bidding reads the missing conversions as poor performance and bids lower, or moves
>   budget. Not observable here: there is no live ad account.
> - _Suspected:_ the click IDs may be recoverable from the redirect's server log. Nothing here does that, and
>   matching a log line to a lead has no shared key today.
>
> **Dependencies.** Whoever owns the redirect (web team) to deploy the fix. Access to the redirect's logs. The
> ads manager, to decide on spend.
>
> **ETA.** Fix: within 1 working day of the web team picking it up. Verification: the reconciliation the
> morning after the fix. A firm time follows once the web team confirms.
>
> **Next update:** after the fix is deployed, or in 24 hours.

## 4. The fix

The redirect forwards the query string byte for byte (`apps/web/app/go/[mode]/route.ts`, the `fixed` mode).
The browser test `apps/web/e2e/broken-installs.spec.ts` shows the loss on the broken redirect and the fix.

## 5. Verification

> **Update 2: fixed and verified.**
>
> - Server log: on 11-28 and 11-29, 0 of 50 ad visits were redirected without the query.
> - Leads with a click ID on the main site: 20 of 21 on 11-28, 9 of 14 on 11-29.
> - Reconciliation: no alert on 11-28 or 11-29. Conversions without a click ID: 1 of 23 and 5 of 20.
>   Unexplained gap 0.
> - **Damage.** Click dates 11-26 and 11-27 hold 41 leads and, by the end of 11-29, 67 conversions per
>   platform with no click ID. At the healthy days' rate (about 14% have none anyway), roughly 58 of the 67
>   should have had one. That is an estimate. The count can still rise as sales stages arrive.
> - **Spend.** Safe to resume normal changes. Treat 11-26 and 11-27 as missing data in any performance review.

## What we changed afterwards, and what is still open

- Run the install check after every change to a redirect, a landing page or a form
  ([verify an install](../verify-install.md)).
- A daily run finds this up to a day late. An hourly check of "leads with a click ID" would be faster
  (`sql/diagnostics/06-click-capture-by-day.sql` is the query). Not built.
- The alert's 40% line was chosen for this demo. Set it from a real account's normal week.
- Support ticket to the ad platform: [draft](support-ticket.md), not sent.

## Run it again

```sh
cd apps/worker
DRILL_OUT=/tmp/incident pnpm exec vitest run incident
```

Dates follow the day you run it. Counts repeat, because the traffic is seeded.

# Launch readiness: should we spend on ads yet?

- **Date:** 2026-12-01. **For:** the Growth Manager. **By:** QA of the conversion tracking in this repository.
- **Verdict: NO-GO for spend that relies on conversion data.** Nothing has ever reached a real ad platform.
- **GO** for demos and for finishing setup. No money is at risk there.

> **Since this was written (8 December):** the verdict stands, but some findings have moved. Meta has accepted test
> events from the deployed pipeline (finding 1: Google still has nothing). Tag Manager ran on the live demo and the Meta
> Pixel fired (finding 4: no Tag Assistant preview, GA4 unchecked). Sentry receives errors and check-ins (finding 5: no
> alert has been tested; no Slack or Better Stack). [Live checks](../evidence/live-2026-12/README.md). The simulator's
> key and the "Meeting showed" stage now exist, and `showed` and `closed_won` from its changes were accepted by Meta as
> test events (finding 3: SQL was not repeated, and no person has moved a stage):
> [the live run](../evidence/phase-10/README.md#sales-simulator-live-8-december).

> **Send delay (9 December):** on the hosted demo a queued conversion waits for a sweep. With GitHub's schedule alone
> that has been a median of 7 hours and up to 21.5. A 10-minute trigger from the database is built, not yet live
> ([ADR 0024](../adr/0024-sweep-dispatch.md)): it needs a token, then a check that runs really arrive.

How to read this:

- **Confirmed** means we saw it: in a test, a local run, or the code.
- **Hypothesis** means we expect it, and have not seen it.
- **Conversion** means a step worth telling an ad platform about (a form sent, a sales stage reached).

All tests ran on made-up data against local stand-ins for HubSpot, Meta and Google, unless a line says
otherwise.

## Must fix before spending

| #   | Finding                                                                                                                                                                                                                                            | Status                                                                    | What to do                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | No conversion has ever been accepted by Google or Meta: the ad accounts are not connected.                                                                                                                                                         | Confirmed                                                                 | Connect a test setup, send one conversion to each, and keep their answers as proof.                                                                     |
| 2   | We don't know what Google does with a conversion when consent is refused or unanswered. Our rule (send only with consent) is provisional.                                                                                                          | Hypothesis                                                                | Run the consent test (Spike D) and confirm or change the rule.                                                                                          |
| 3   | Sales stages count only when a person, or the sales simulator's own key, changes them. That key and the "Meeting showed" stage are not set up.                                                                                                     | Confirmed                                                                 | Create both in HubSpot, then move one test lead through every stage.                                                                                    |
| 4   | The tracking has not been checked on a live site with Google Tag Manager.                                                                                                                                                                          | Confirmed                                                                 | Follow [verify an install](verify-install.md) on the real pages before the first paid click.                                                            |
| 5   | The alerts have never reached a real Slack, Sentry or Better Stack: there are no accounts.                                                                                                                                                         | Confirmed                                                                 | Create them, add the three addresses, and trigger one test alert each.                                                                                  |
| 13  | The made-up addiction-treatment site sends Google an offline conversion carrying only the ad click ID. We have not confirmed that Google's customer data policy allows even that for a health advertiser. New sensitive sites send Google nothing. | Confirmed (the setting); the policy question is a hypothesis              | A real health advertiser confirms Google's customer-data policy covers click-ID-only offline imports before turning this on (`sensitiveGoogleOffline`). |
| 14  | The ad accounts have none of the settings in the [measurement plan](../measurement-plan.md): primary and secondary actions, attribution windows and counting. Google imports count Every and Microsoft goals count All unless changed.             | Confirmed (no account exists); the defaults are from the platforms' pages | Set each action as the plan says, record who did it and the plan version, and keep a screenshot.                                                        |
| 15  | No sales-stage action has enough volume to bid on in the simulated month. Real volume is unknown.                                                                                                                                                  | Confirmed on simulated data; real volume is a hypothesis                  | Run `pnpm ops measurement` on real traffic; optimise for the website lead until a stage passes.                                                         |

## Fix soon, or accept in writing

| #   | Finding                                                                                                                                                         | Status                                                           | What to do                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 7   | A broken redirect removes every ad click. We notice at the next daily check, up to a day late.                                                                  | Confirmed in a rehearsal ([incident](incident/README.md))        | Test redirects after every web change. Ask for an hourly click check if a day is too slow. |
| 8   | We store no visitor IP address. Meta will match fewer people, and visitors with Global Privacy Control (a browser "don't share" signal) are never sent to Meta. | Confirmed (the rule); the size of the match loss is a hypothesis | Accept it, or have privacy counsel review storing an IP for a short time.                  |
| 9   | Google clicks that carry only `gbraid` or `wbraid` (common on Apple devices) cannot be sent under our current safety rule.                                      | Confirmed (the rule); the share of traffic is a hypothesis       | Revisit the rule before real campaigns, and measure the share in week one.                 |
| 10  | Lead values for the clinic and local-services sites are estimates from SaaS funnel rates (kept by decision).                                                    | Confirmed                                                        | The business owner confirms the values before bidding uses them.                           |
| 11  | If a person is deleted in HubSpot just as a slow form write is retried, the retry could create them again.                                                      | Hypothesis (found by reading the code)                           | Fix before handling real people's data.                                                    |
| 12  | The alert limits (for example "40% of conversions have no click ID") are guesses.                                                                               | Confirmed                                                        | Reset them from two normal weeks of real traffic.                                          |
| 16  | Meta's planned click window is 7 days, so a later sales stage is not credited to the ad.                                                                        | Confirmed (the window); the share of late stages is a hypothesis | Read the late share in `pnpm ops measurement`; don't judge Meta on late stages.            |
| 17  | Some platform settings are unconfirmed: a Meta counting setting, Microsoft's default window, TikTok's current default window and volume figure.                 | Hypothesis ([ADR 0021](../adr/0021-measurement-plan.md))         | Check each in the account before spend and update the plan.                                |

## What works today

| Check                                                                               | Status                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Every record in a simulated month is counted and explained (unexplained gap 0).     | Confirmed                                                             |
| A timeout is shown as "unknown", never as success, and a retry reuses the same ID.  | Confirmed against fakes                                               |
| Nothing is sent without consent, and no health wording leaves for a sensitive site. | Confirmed in tests                                                    |
| A person who sends the form twice counts as one lead conversion per platform.       | Confirmed in tests; set each platform's counting to match             |
| A person's data can be erased, and the counts still add up.                         | Confirmed in tests; HubSpot and the platforms need their own deletion |

## Before changing this to GO

1. Findings 1 to 5 and 14 closed (and 13 before any health advertiser), each with proof saved under
   `docs/evidence/`.
2. Seven days of real test traffic where `pnpm ops reconcile` shows an unexplained gap of 0.
3. One person who is not an engineer has read this page and can say what to do next.

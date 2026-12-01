# Measurement plan: what to bid on

**For:** the Growth Manager. **Plan:** `measurement-1`, 2026-12-01 ([details and sources](adr/0021-measurement-plan.md)).
**Nothing here has been set in an ad account: there is none yet.** All data is made up.

A **primary** action is the one a campaign's bidding learns from. **Secondary** actions are reported only. Every
action starts as secondary.

## Per platform

| Platform  | Make primary, when ready                      | Until then             | Why                                                                        | Enough volume                                 | Set by hand                                                       |
| --------- | --------------------------------------------- | ---------------------- | -------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| Google    | **Sales accepted** (rehab: coverage verified) | Website lead           | A person's sales decision that still comes often and soon                  | 15 in 30 days, ideally within 7 days of click | 90-day click window; count One on leads and stages up to verified |
| Microsoft | **Sales accepted** (rehab: coverage verified) | Website lead           | Same                                                                       | 30 in any 30 days, or bidding stops           | 90-day window; count Unique (default is All)                      |
| Meta      | **Website lead**                              | (it is the first step) | Later sales stages from a website form don't train Meta's CRM optimisation | About 50 a week per ad set                    | 7-day click, 1-day view                                           |
| TikTok    | **Website lead**                              | (the only step sent)   | We can't send TikTok a website lead's later stages                         | About 25 results before delivery settles      | 7-day click, 1-day view; count Once                               |

- **Showed** and **Won / admitted** count **Every** (one per deal) on Google and Microsoft.
- **Rehab on Meta and TikTok:** no website lead is sent, so there is nothing to bid on. Meta's later stages go out
  with neutral names, as secondary.
- Meta's counting setting and TikTok's volume figure are **UNVERIFIED**; check them in the account.

## What each value means

A value is an **estimate for bidding, not revenue**: the chance this step ends in a sale, times an average sale.
The chances are assumptions chosen for the demo.

| Step                               | Software company (USD) | Rehab (USD) | Clinic, local services (USD) |
| ---------------------------------- | ---------------------- | ----------- | ---------------------------- |
| Website lead or call               | 104                    | 32          | 16                           |
| Qualified                          | 260                    | 80          | 40                           |
| Sales accepted / coverage verified | 520                    | 160         | 80                           |
| Showed to the meeting              | 650                    | 200         | 100                          |
| Won / admitted                     | the deal's amount      | 400         | the deal's amount            |

A sensitive site never sends a real amount. Clinic and local-services numbers are borrowed from the software
rates: confirm them before bidding on value.

## When to switch the primary action

For Google and Microsoft; on Meta and TikTok the website lead stays primary. Check monthly with
`pnpm ops measurement --days 30`.

1. **Start:** optimise for the website lead. Keep every sales stage secondary.
2. **Move to Sales accepted** when, over the last conversion cycle, it passes the platform's volume figure, mostly
   arrives within 7 days of the click (Google), reconciliation shows no unexplained gap, and the platform shows no
   unresolved errors. Google advises uploading for one to two conversion cycles first.
3. **Go deeper** (Showed, then Won) only when that stage passes the same checks. Pick **one** step per goal.
4. **Go back** a step as soon as volume falls below the figure. Going back needs no waiting.

A person makes the change in the ad account and writes down the date, the action and the plan version.

## Reading the check's flags

| Flag                     | What to do                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| Too few to optimise      | Keep it secondary; optimise for an earlier step the report names                            |
| Primary with no sends    | Don't bid on it; find out why nothing was sent                                              |
| Value mismatch           | Don't use value bidding until engineering fixes it                                          |
| Later than the window    | The platform won't credit these: lengthen the window if possible, or bid on an earlier step |
| Sent although never sent | Ask engineering which version sent it                                                       |

The check counts all sites together. "Too few" is certain; "enough" still has to be true for each campaign.

# Signal design

What counts as a conversion, who may say it happened, what it is worth, and how a new action is turned on.
Decided in Phase 8 (2026-11-29). Nothing here has been sent to an ad platform yet. Platform facts link to the
platform's own page (read 2026-11-29); anything marked **UNVERIFIED** has no source or live check behind it.
The routing and consent rules are in [ADR 0005](adr/0005-routing-policy.md). Click IDs from a visit or a form are
stored only with `ad_storage` granted and no Global Privacy Control signal
([ADR 0010](adr/0010-browser-capture-and-the-lead-form.md), decision 2).

All businesses, leads, rates and amounts are synthetic.

## 1. Rules that don't move

1. **The agent never sets a primary action.** An approved triage disposition is secondary at most. The database
   refuses a primary `conversion_event` recorded by `agent_approved`.
2. **Primary = a sales outcome a person recorded**: `sql_accepted`, `showed`, `closed_won` (rehab: `verified`,
   `showed`, `admit`). In the demo a sales simulator stands in for the person, and its events are labelled as
   such (section 6).
3. **One event, one identity.** `event_id` is stable across retries and shared by the browser and the server
   (section 7).
4. **Event time is when it happened**, not when we heard about it or sent it. It is never moved to get under a
   platform's age limit.

## 2. Taxonomy

### B2B SaaS (and the clinic and local-services fixtures)

| Action         | What happened                                                                 | Evidence in HubSpot                                                            | Recorded by                  | Tier      | Once or repeatable  |
| -------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------- | --------- | ------------------- |
| `lead`         | A form was submitted                                                          | none (our own `Lead` row)                                                      | `website`                    | secondary | once per lead       |
| `mql`          | A person approved the agent's `qualified` label, or moved the lifecycle stage | `triage_disposition = qualified`, or `lifecyclestage = marketingqualifiedlead` | `agent_approved` or `person` | secondary | once per lead       |
| `sql_accepted` | Sales accepted the lead                                                       | `lifecyclestage = salesqualifiedlead`                                          | `person`                     | primary   | once per lead       |
| `showed`       | The booked meeting took place                                                 | deal stage **Meeting showed** (a custom stage, below)                          | `person`                     | primary   | repeatable: deal ID |
| `closed_won`   | A deal was won                                                                | `dealstage = closedwon`                                                        | `person`                     | primary   | repeatable: deal ID |

- HubSpot's default deal pipeline has no "showed" stage. We add a custom stage to it. HubSpot generates the stage's
  ID per account, so the mapping reads the ID from configuration, never a hard-coded string (Phase 10). A meeting
  outcome was the alternative; it needs another webhook subscription and says less about the deal.
- `mql` is counted once: whichever of the two evidences arrives first makes the event.
- `nurture` and `needs_review` are not conversions. `spam` and `duplicate` are correction candidates (Phase 12).
- A no-show records nothing new. An event that didn't happen is not a negative conversion.

### Rehab (sensitive site)

| Internal action  | Meaning                     | Evidence                                             | Recorded by                  | Tier      | Once or repeatable         |
| ---------------- | --------------------------- | ---------------------------------------------------- | ---------------------------- | --------- | -------------------------- |
| `lead` / `call`  | A form, or a phone call     | our `Lead` row / call-tracking webhook (not built)   | `website` / `call_tracking`  | secondary | once / repeatable: call ID |
| `qualified_call` | The caller or lead is a fit | disposition `qualified`, or `marketingqualifiedlead` | `agent_approved` or `person` | secondary | once per lead              |
| `verified`       | Coverage verified           | `lifecyclestage = salesqualifiedlead`                | `person`                     | primary   | once per lead              |
| `showed`         | Arrived for the assessment  | deal stage **Meeting showed**                        | `person`                     | primary   | repeatable: deal ID        |
| `admit`          | Admitted                    | `dealstage = closedwon`                              | `person`                     | primary   | repeatable: deal ID        |

The same HubSpot change means a different action on a different site, so the mapping is by (site vertical, object,
property, value). A first-time caller and a repeat caller are different things; the call fixtures (Phase 9 or 10)
must count a caller once and keep later calls as occurrences.

### Names that leave the building

Internal names can say too much. Meta forbids health information in event names and custom data, and says names
"must not reflect, imply, or be based on" it
([About prohibited information](https://www.facebook.com/business/help/361948878201809)). A sensitive site
therefore sends **neutral names**:

| Internal action            | Non-sensitive site: Meta / Google action  | Sensitive site: Meta / Google action |
| -------------------------- | ----------------------------------------- | ------------------------------------ |
| `lead`, `call`             | `Lead` / `synthetic_lead`                 | `Lead` / `synthetic_stage_1`         |
| `mql`, `qualified_call`    | `mql` / `synthetic_mql`                   | `stage_2` / `synthetic_stage_2`      |
| `sql_accepted`, `verified` | `sql_accepted` / `synthetic_sql_accepted` | `stage_3` / `synthetic_stage_3`      |
| `showed`                   | `showed` / `synthetic_showed`             | `stage_4` / `synthetic_stage_4`      |
| `closed_won`, `admit`      | `closed_won` / `synthetic_closed_won`     | `stage_5` / `synthetic_stage_5`      |

Microsoft goals use the Google names. TikTok receives only the website `Lead`, and nothing from a sensitive site
([ADR 0016](adr/0016-microsoft-ads-and-tiktok.md)).

Meta can also restrict a whole data source by category, up to blocking its lower-funnel or all events, and applies
the dataset's majority category to sources left uncategorised
([data source categories](https://www.facebook.com/business/help/511197658391698)). So the sensitive site should
not share a dataset with the others. Only one demo dataset is planned; that is a decision for before Phase 10.

## 3. Which event bids

**The deepest reliable event that still happens often enough to learn.** Deeper is closer to revenue, but a
bidding system learns from volume, and a stage that happens a few times a month, or weeks after the click, teaches
it little. Google's lead-generation guidance asks for an action with **at least 15 conversions in the last 30 days**,
ideally happening **within 7 days** of the ad interaction, and advises against bidding on goals from several funnel
stages at once ([best practices for high-quality leads](https://support.google.com/google-ads/answer/13489421)).

So two things are kept apart:

- **Our tier** (`conversion_event.tier`): `primary` marks a sales outcome good enough to bid on.
- **The account setting:** exactly **one** of those actions per goal is set primary in the ad account, the others
  secondary. Google reports secondary actions without bidding on them
  ([primary and secondary actions](https://support.google.com/google-ads/answer/11461796)).

How the one is chosen, per vertical and per platform, from the last 30 days:

1. Take `closed_won` (`admit`) if it passes both checks.
2. Otherwise `showed`, otherwise `sql_accepted` (`verified`).
3. If none passes, bid on none of them: keep optimising for the website `Lead` and say so in the report.

For this demo the expected choice at real volume is `sql_accepted` (rehab: `verified`). The synthetic data is far
below 15 a month, so **no action qualifies today** and every action stays secondary.

Meta's CRM-stage optimisation ("Conversion Leads") works only with Meta Lead Ads, wants about 200 leads a month, a
stage reached within 28 days and a 1% to 40% rate, and says its payload isn't for website leads
([CRM integration](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration),
[developer implementation](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration/crm-integration/3-implementing-the-crm-integration)).
Our leads come from web forms, so stage events sent to Meta are measurement signals: **we don't claim they train
Conversion Leads.**

The choice per platform, with counting, windows and volume guidance, is the
[measurement plan](measurement-plan.md) ([ADR 0021](adr/0021-measurement-plan.md)), checked against the ledger by
`pnpm ops measurement`.

## 4. Values, currency and windows

### Values

An early stage is worth what it is likely to become:

> value(stage) = P(won | reached stage) × average won value

The rates below are **assumptions chosen for the demo**, not measurements. The average won values are the mean of
the synthetic generator's amounts (SaaS 1,800 / 2,400 / 3,600; others 320 / 480). Once the sales simulator runs
(Phase 10), recompute both from at least 90 days of matured leads and bump the rule version.

**Clinic and local services:** their values (16, 40, 80, 100) are estimates that reuse the **SaaS** rates with
their own average won value (400). They are kept as they are (decided 2026-12-01); a real business of either kind
would need its own rates before bidding on them.

| B2B SaaS stage | Rate to next stage | P(won) | Value (USD)     |
| -------------- | ------------------ | ------ | --------------- |
| `lead`         | 40%                | 0.04   | 104             |
| `mql`          | 50%                | 0.10   | 260             |
| `sql_accepted` | 80%                | 0.20   | 520             |
| `showed`       | 25%                | 0.25   | 650             |
| `closed_won`   |                    | 1      | the deal amount |

| Rehab stage      | Rate to next stage | P(admit) | Value (USD) |
| ---------------- | ------------------ | -------- | ----------- |
| `lead` / `call`  | 40%                | 0.08     | 32          |
| `qualified_call` | 50%                | 0.20     | 80          |
| `verified`       | 80%                | 0.40     | 160         |
| `showed`         | 50%                | 0.50     | 200         |
| `admit`          |                    | 1        | 400 (fixed) |

- **A sensitive site sends only the fixed table values**, never an amount from a deal or an invoice: a real amount
  can say what was bought.
- A value is stored on the `conversion_event` when the event is made and never recalculated. A change of amount
  (a partial refund) is a correction with the new **total** (Phase 12), not a second conversion.
- Values are estimates for bidding, not revenue. Reports show them in their own column.

### Currency

USD for every event, stored with the value (`value` and `currency` are set together or not at all). The demo ad
account must be created in USD; check it in Spike D.

### Windows and age limits

| Limit                                  | Value                                                                                  | Source                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Google click-through conversion window | set per action, 1 to 90 days; default 30. **We set 90** on the offline actions         | [conversion windows](https://support.google.com/google-ads/answer/3123169)                                                      |
| Google click ID retention              | 90 days; a later conversion can't be imported                                          | [import errors](https://support.google.com/google-ads/answer/13321563)                                                          |
| Google, matched by user data only      | 63 days (we send no user data: ADR 0004)                                               | [offline imports FAQ](https://support.google.com/google-ads/answer/10029210)                                                    |
| Google, click too recent               | wait 6 hours after the click                                                           | [import errors](https://support.google.com/google-ads/answer/13321563)                                                          |
| Google, new conversion action          | wait 4 to 6 hours before its first upload                                              | [file import guide](https://support.google.com/google-ads/answer/7014069)                                                       |
| Meta `event_time`                      | at most 7 days before sending; one older event rejects the whole request               | [server event parameters](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/server-event)   |
| Meta browser/server deduplication      | same `event_id` and name within 48 hours                                               | [deduplication](https://developers.facebook.com/documentation/ads-commerce/conversions-api/deduplicate-pixel-and-server-events) |
| Meta attribution window                | an ad-set setting: click 1 or 7 days, view 1 day; 7-day click or 1-day view by default | [attribution settings](https://www.facebook.com/business/help/460276478298895) (read 2026-12-01)                                |

Reconciliation (Phase 13) groups by click date and marks a date immature until the action's usual lag has passed:
`lead` 1 day, `mql`/`qualified_call` 7, `sql_accepted`/`verified` 14, `showed` 30, `closed_won`/`admit` 90. These
lags are assumptions too.

## 5. Secondary-first rollout

A new action doesn't bid on the day it is created.

1. Create it in the account as **secondary** (observation only).
2. Check the payload with `validateOnly` (Google) or a test event code (Meta).
3. Send daily. Google recommends uploading consistently for **one to two conversion cycles** before an imported
   action goes into the "Conversions" column
   ([offline imports FAQ](https://support.google.com/google-ads/answer/10029210)).
4. Promote it only when all of these hold for the last cycle: reconciliation shows no unexplained gap; the
   platform's diagnostics show no unresolved error reason; the volume and delay checks in section 3 pass.
5. A person makes the change in the ad account and records it (date, action, rule version). Code never changes
   which action bids.
6. Demoting is the same step backwards, and needs no waiting.

## 6. How the sales simulator's writes count as "a person"

**Problem.** A primary action needs a person's change, and the mapping fails closed on `changeSource`. The sales
simulator writes through the API, which arrives as `changeSource: INTEGRATION` with the key's `sourceId` (seen live
for a service key, 2026-11-28), exactly like our own sync, the seed and, probably, Sim.

**Decision.** The simulator gets **its own HubSpot service key**, used by nothing else, and that key's `sourceId` is
listed in configuration per portal.

A stage change is a sales outcome when either:

- `changeSource` is one of the UI and mobile sources (`PERSON_CHANGE_SOURCES`) → `recorded_by = person`; or
- `changeSource = INTEGRATION` **and** `sourceId` is on that portal's sales-simulator list →
  `recorded_by = simulated_sales`.

Anything else, including a missing `sourceId` or an empty list, makes no primary event.

- `triage_disposition` is never a primary signal, whatever the source. The simulator key never writes it.
  (`--simulate-triage` uses the normal integration key and marks the result `simulated_triage`.)
- The list holds only the demo portal's simulator key. Never the OAuth app, the seed key, Sim's credential or a
  key shared with any of them. Phase 10 refuses to start if a listed ID equals the key used for syncing or seeding,
  where that ID is known.
- `simulated_sales` stays visible in the ledger, reconciliation and every report, so a simulated outcome is never
  presented as a person's.
- Lifecycle stages only move forward; a simulator write that HubSpot ignores produces no event.

**Seen live (Phase 10, [evidence](evidence/phase-10/README.md)):** a second service key in the same account gets its own
`sourceId`, `deal.propertyChange` events carry it too, and the OAuth app's writes carry a third.
**UNVERIFIED:** what Sim's HubSpot block sends.

`packages/crm-hubspot/src/conversion-mapping.ts` implements this section (Phase 10). The lists are
`HUBSPOT_SALES_SIM_SOURCE_IDS`, `HUBSPOT_INTEGRATION_SOURCE_IDS` and `HUBSPOT_SHOWED_STAGE_IDS`.

Two points it adds:

- `--simulate-triage` marks the contact `triage_source = simulated_triage`, and its `mql` is recorded as
  `simulated_triage` (secondary only).
- A `qualified` disposition written through the API counts as `agent_approved` only when an approval is recorded
  for the lead. The mark stays on a contact, so a later API write of `qualified` to a marked contact would also be
  read as simulated; use the mark only where no agent runs.

## 7. Event identity

`conversionEventId` in `@repo/core`:

- once per lead: `sha256(lead_id|action)`, lower-case hex;
- repeatable (`call`, `showed`, `closed_won`, `admit`): `sha256(lead_id|action|occurrence_key)`, with the call,
  booking, deal or order ID as the key;
- the website `lead`: the **UUID the browser made at submit**, reused as the Pixel `eventID`, the CAPI `event_id`
  and the Data Manager `transactionId`, so the platform can deduplicate the pair.

No timestamp goes into an ID, so a retry, a replay or a re-delivered webhook gives the same one. Google treats a
second event with the same `transactionId` on the same action as an **adjustment**, not a new conversion
([send events](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events)), so
a retry must send identical values.

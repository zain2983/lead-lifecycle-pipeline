# Case study: conversions you can account for

The same study as the web page `/case-studies/conversions`.

**The business is invented and all data is synthetic.** This is test-level work: synthetic clicks, no ad spend, no
campaign. Meta has a real dataset, which the server sends test events only; no Google Ads client account was opened.
Platform answers below come from in-process fakes.

**Four destinations are built.** Google and Meta have test-level checks (Google validates a request before ingesting
it; every Meta request carries a test event code). Meta has accepted test events, the deployed pipeline's own among them.
Google's checks have run only against in-process fakes. Microsoft and TikTok are offline only: golden payloads, no
account. Nothing has reached Google, Microsoft or TikTok.

This study's numbers were recorded with Google and Meta, before the other two were built. Microsoft and TikTok have
their own offline evidence: [decision record](../../../docs/adr/0016-microsoft-ads-and-tiktok.md),
[golden payloads and a seeded month with all four](../../../docs/evidence/phase-16/more-destinations.md).

## The problem (simulated)

A fictional business buys ads on Google and Meta. A visitor clicks, sends a form, and a salesperson records the
outcome days or weeks later in the CRM. The ad platform can only be told if the click ID survives the whole trip.

A broken install often raises no error. Forms still arrive. So the pipeline has to answer, for every record: did it
arrive, and if not, why?

## The path of one sale

```text
Ad click (gclid, fbclid, msclkid or ttclid)  <- a redirect that drops the query loses it here, with no error
  |
Capture and consent (memory first; stored on the device only after the visitor agrees)
  |
Form (lead, consent answer and CRM write job saved in one transaction)   <- no stored session: still recorded
  |
CRM stage change (a person in HubSpot; in the demo a labelled sales simulator)
  |
Conversion event (one stable ID, a value, the time the change happened)
  |
Routing, per platform   -> send, wait, or withhold with one recorded reason
  |
Delivery ledger (every attempt and status answer, as it came back)
  |
Daily reconciliation (passed, excluded, lost or pending, or unexplained)
```

Sources: [capture](../../../docs/adr/0010-browser-capture-and-the-lead-form.md),
[signal design](../../../docs/signal-design.md), [routing policy](../../../docs/adr/0005-routing-policy.md).

## Decisions

### Routing and consent

- **A missing session never blocks a conversion.** A sales stage change in the CRM is recorded either way. A session
  only fills gaps and never overwrites a supplied value.
- **A platform gets a conversion only on its own click ID.** An email match alone routes nothing, so one channel does
  not claim another's sale.
- **Nothing is sent without granted consent.** This is stricter than needed in places, and provisional for Google
  until a live consent test is run.
- **Global Privacy Control.** Meta's limited-data mode needs a location. None is stored, so the event is withheld
  instead of sent with an invented one.
- **One website lead per person per site.** A repeat form submission is stored, and its conversion is withheld. This
  is our rule, counted per person and not per ad click.
- **One reason per withheld event**, with the rule version.

[The rules, with the platform pages they rest on](../../../docs/adr/0005-routing-policy.md)

### One event ID, and deduplication

- The ID is built from the lead and the action (plus the deal or booking for actions that repeat). No timestamp goes
  in, so a retry or a re-delivered webhook gives the same ID.
- The website lead reuses the ID the browser made at submit, so a pixel and a server event can be paired.
- It is sent to Meta and TikTok as `event_id` and to Google as `transactionId`. Microsoft takes no ID: a conversion
  is its click ID, goal name and time.
- An event time is never changed to get past a platform's age limit.

[Code](../../../packages/core/src/events.ts), [signal design, sections 1 and 7](../../../docs/signal-design.md). Meta
deduplicated one browser and server pair in Test events ([live checks](../../../docs/evidence/live-2026-12/README.md));
the server half was sent by a one-off script. No other platform's deduplication has been checked.

### A ledger with honest outcomes

| State             | Meaning                                                                                |
| ----------------- | -------------------------------------------------------------------------------------- |
| `accepted`        | The platform's answer says it took the event. For Google, only after the status check. |
| `partial`         | The platform processed part of the request.                                            |
| `rejected`        | Refused, by the platform or by a local check before sending.                           |
| `not_sent_policy` | Withheld by a rule. The reason is stored.                                              |
| `duplicate`       | Recognised as already there.                                                           |
| `pending`         | Waiting: for a status, a click that is too recent, credentials.                        |
| `unknown`         | No answer. A timeout is never shown as failed or accepted.                             |

A retry after a timeout carries the same event ID.
[Tests](../../../packages/destinations/delivery/test/delivery.test.ts),
[chaos suite](../../../docs/evidence/phase-11/README.md) (a killed worker, timeouts, double replay; all against
fakes).

### Corrections, the way each platform allows

- **Google, partial refund:** restate the new total under the original ID, and only if the original is recorded as
  accepted. An unknown ID would create a new conversion.
- **Google, spam or test lead:** the Data Manager API has no retraction. The pipeline prepares a file; a person
  approves it and uploads it.
- **Meta and TikTok:** no retraction or restatement. The item is marked not correctable.
- **Microsoft:** retract and restate through its API, built offline only.
- Late items are quarantined (a 54-day window). A lead score alone retracts nothing.

[Decision record](../../../docs/adr/0011-corrections.md),
[tests and the file](../../../docs/evidence/phase-12/README.md). The file's header row is unverified: the template
downloads only inside an ad account.

### The sensitive site

One demo site is a rehab clinic, so its rules are tighter.

- The only identifier Meta gets is its own click value: no email, phone, browser ID, IP or user agent.
- The only identifier Google gets is the click ID, and only because this demo site switches that on. A new sensitive
  site sends Google nothing.
- Outgoing names are neutral ("stage_3") and values come from a fixed table.
- No website event goes to Meta, from the server or the pixel.

[Rule R6](../../../docs/adr/0005-routing-policy.md). Whether Google's customer data policy allows even a
click-ID-only import for health is unverified. A real health advertiser would need that answered first.

## The reconciliation

A simulated month, click dates 2026-11-01 to 2026-11-30, on local Postgres with fake destinations.
**Unexplained gap: 0.** ([The full report](../../../docs/evidence/phase-13/01-seeded-month.md))

| Hop                            | Total | Passed | Excluded | Lost or pending | Unexplained |
| ------------------------------ | ----- | ------ | -------- | --------------- | ----------- |
| Visit sent the form            | 190   | 122    | 68       | 0               | 0           |
| Lead has a CRM contact         | 153   | 136    | 16       | 1               | 0           |
| Contact has a sales stage      | 136   | 82     | 30       | 24              | 0           |
| CRM change became a conversion | 158   | 121    | 37       | 0               | 0           |
| Google: released               | 274   | 119    | 154      | 1               | 0           |
| Meta: released                 | 274   | 67     | 206      | 1               | 0           |
| Google: request taken          | 119   | 119    | 0        | 0               | 0           |
| Meta: request taken            | 67    | 62     | 0        | 5               | 0           |
| Google: processed              | 119   | 114    | 0        | 5               | 0           |
| Meta: processed                | 62    | 62     | 0        | 0               | 0           |

"Processed" is the fake's answer. Synthetic clicks can't be checked in an ad account.

The largest and most telling policy exclusions:

| Platform | Reason                    | Count | In plain words                                |
| -------- | ------------------------- | ----- | --------------------------------------------- |
| google   | `no_own_click_id`         | 98    | The click came from another platform.         |
| meta     | `no_own_click_id`         | 136   | The click came from another platform.         |
| google   | `no_click_id`             | 39    | No ad click ID captured.                      |
| google   | `consent_denied`          | 6     | Sharing refused.                              |
| google   | `consent_unspecified`     | 7     | No answer.                                    |
| meta     | `consent_denied`          | 10    | Sharing refused.                              |
| meta     | `sensitive_website_event` | 11    | A sensitive site sends Meta no website event. |
| google   | `repeat_submission`       | 4     | The same person sent the form again.          |
| meta     | `repeat_submission`       | 6     | The same person sent the form again.          |

The gap can be other than 0. In the tests, a stage change with no queued job, or deleting the jobs, is reported as
unexplained.
([Test](../../../apps/worker/test/month.test.ts),
[counting rules](../../../docs/adr/0013-reconciliation-counting.md))

### The trace: one record at a time

The trace samples 10 records, accepted and missing, recent and old, and runs seven checks on each. In this run 6
failed no check. The other 4 first broke at "click ID captured" for the platform in question, and the report shows the
policy reason beside it. A "?" means a check could not be made. It is not a pass: for example, Google action names
need a configured account. ([Trace output](../../../docs/evidence/phase-13/02-trace.md))

## The incident drill

A rehearsal on made-up traffic with local fakes. The ad link's redirect started dropping the query string. The counts
are conversions with no click ID, per platform.

| Day        | Install | Google | Meta  | Alert |
| ---------- | ------- | ------ | ----- | ----- |
| 2026-11-23 | healthy | 4/23   | 4/23  | none  |
| 2026-11-24 | healthy | 2/19   | 2/19  | none  |
| 2026-11-25 | healthy | 2/18   | 2/18  | none  |
| 2026-11-26 | broken  | 17/17  | 17/17 | both  |
| 2026-11-27 | broken  | 24/24  | 24/24 | both  |
| 2026-11-28 | healthy | 1/23   | 1/23  | none  |
| 2026-11-29 | healthy | 5/20   | 5/20  | none  |

- The unexplained gap stayed 0 every day. Nothing vanished: the reason changed.
- The alert went to a fake receiver. Detection takes up to one day: the job is daily.
- Root cause from the server log: on 2026-11-26, 22 of 22 ad visits lost the query.
- Verified after the fix: 0 of 50 ad visits lost the query on the next two days, and no alert fired.
- Damage: 41 leads and 67 conversions per platform on the two broken dates had no click ID. An estimated 58 of the 67
  should have had one.

[Incident write-up](../../../docs/qa/incident/README.md),
[daily counts](../../../docs/evidence/phase-13/incident/daily.txt),
[server log](../../../docs/evidence/phase-13/incident/access-log-excerpt.txt),
[launch readiness: no-go](../../../docs/qa/launch-readiness.md)

## Broken installs, caught by tests

Seven browser tests. Each shows the loss, then the fix, and reads both from the database.

| Test                                                                   | Broken                                        | Fixed                                                    |
| ---------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------- |
| a redirect that drops the query string loses the click                 | No click ID. Nothing to send.                 | Click kept.                                              |
| a single-page app that starts tracking late loses the click            | No click ID.                                  | Recovered from the browser's navigation entry.           |
| a custom fetch submit that drops the hidden fields loses the click     | No click ID and no session.                   | The whole payload is sent.                               |
| a second domain without link decoration loses the click                | No click on the booking lead; a new session.  | Click and session carried across.                        |
| consent: an unwired banner loses the answer; a rejection loses no lead | Accepted, but stored as unanswered. Withheld. | Stored as granted. A rejection still records the lead.   |
| Global Privacy Control: ignored it is lost; detected it is honoured    | Signal ignored; Meta would send.              | Signal stored; Meta is withheld.                         |
| an ad-blocked pixel: only the server's record keeps the conversion     | Pixel-only install: no lead, no event.        | The server holds the event under the browser's event ID. |

"Would send" here is a routing decision, not a delivery.
[Tests](../../../apps/web/e2e/broken-installs.spec.ts),
[a recorded run, 15 passed](../../../docs/evidence/phase-9/01-playwright.txt),
[cases with no automated test](../../../docs/qa/install-checklist.md).

## Honest limits

- Test-level. Synthetic clicks, synthetic people, no ad spend, a simulated sales team.
- Only Meta's Conversions API has been called, with test events. Nothing has reached Google, Microsoft or TikTok, so
  their acceptance, error texts and processing reasons are unproven. ([Delivery evidence](../../../docs/evidence/phase-10/README.md))
- What Google does when consent is refused or unanswered is untested.
- The tag manager container is hand-written; it was imported and published once, and its GA4 tags have not been checked.
  The hand-off to a second domain was checked live in headless Chromium; Safari and Firefox were not tested. An ad
  blocker can remove both Tag Manager and the click ID. ([Capture evidence](../../../docs/evidence/phase-9/README.md))
- Slack and Better Stack alerts have never been connected, and no Sentry alert has been tested. The two timed diagnosis drills are not written, and no non-engineer has
  read the QA note yet. ([Reconciliation evidence](../../../docs/evidence/phase-13/README.md))
- The reconciliation numbers come from hundreds of leads. A separate run of 50,000 conversions measured throughput and
  the reconciliation's cost, but against mock servers, so it says nothing about any platform's speed or limits.
  ([Load results](../../../docs/evidence/phase-14/load.md))
- One sale was traced end to end on this machine only (35 spans, nothing exported), and the HubSpot parts were checked
  against payloads recorded from a test account. ([Trace](../../../docs/evidence/otel/README.md),
  [recorded payloads](../../../packages/crm-hubspot/fixtures/recorded/README.md))
- Which action each platform should bid on is a written plan, checked against the ledger and not against any platform.
  ([Measurement plan](../../../docs/measurement-plan.md))
- The simulator writes the rows the web app and webhook intake write. It is not the web app.
- The Salesforce adapter is offline only, with no live subscription.
  ([What is unproven](../../../docs/salesforce-cdc.md))
- The seeded month and its trace used rule versions `routing-2` and `recon-2`. The incident drill's files are from
  an earlier run under `routing-1` and `recon-1`.

# Verify an install

Use this after installing tracking, and after any change to a redirect, landing page, form, consent banner or
tag. It takes about 20 minutes. The **why** behind each check is in the
[install checklist](install-checklist.md).

You need: a browser with developer tools, the ad's real link, and access to the pipeline's database and CRM.
Use a made-up person: an `@example.com` email and a `+1 201-555-01xx` phone. Never test with a real one.

Write **pass**, **fail** or **not checked** for each step. "Not checked" is not a pass.

## A. In the browser

| #   | Do this                                                                                               | Pass when                                                        | If it fails                                                    |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | Open the ad's final link with `?gclid=TestAbC123&fbclid=TestXyZ789` added. Go through every redirect. | The landing page's address still has both values, same capitals. | A redirect drops or changes the query.                         |
| 2   | Open the Network tab and reload. Accept the consent banner.                                           | A request to `/api/collect` is answered 200 after accepting.     | Tracking didn't start, or the banner isn't wired.              |
| 3   | In the console, look at the form's hidden fields.                                                     | `gclid`, `fbclid` and the consent fields are filled.             | Tracking started too late, or the form was added without them. |
| 4   | Follow any link to a booking or checkout domain.                                                      | The new address carries the click ID.                            | The link isn't decorated: the domain isn't listed.             |
| 5   | Repeat step 1 in a private window with an ad blocker on, and send the form.                           | The form succeeds.                                               | The conversion depends on a browser pixel.                     |
| 6   | Repeat with Global Privacy Control on.                                                                | The consent fields show ad personalisation denied.               | The signal is ignored.                                         |
| 7   | Repeat and reject the banner, then send the form.                                                     | The form succeeds. No ad cookie is set.                          | A rejection loses the lead, or tracking runs without consent.  |

## B. In the data

| #   | Do this                                                                     | Pass when                                                                                    | If it fails                                           |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 8   | Run `pnpm ops reconcile --date <today>`.                                    | Unexplained gap 0, and your test lead appears at each hop.                                   | Read the reason on the row where it stops.            |
| 9   | Open the CRM contact.                                                       | The click properties match what you typed, character for character.                          | The upsert didn't run, or a value was cut or changed. |
| 10  | Run `pnpm ops trace --sample 20 --days 2 --read-crm`.                       | No record you made breaks at "Click ID captured", "Kept on the CRM record" or "Consent met". | The report names the first broken handoff.            |
| 11  | Move the test contact to a sales stage, as a person would. Reconcile again. | A conversion is recorded, with the time of the stage change.                                 | See `not_a_sales_outcome` or `no_rule_for_change`.    |

## C. At the platforms

| #   | Do this                                                    | Pass when                                                                                                | If it fails                               |
| --- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 12  | Meta: watch Test events while sending the form.            | The browser and server events show as one, deduplicated.                                                 | The two use different event IDs or names. |
| 13  | Google: read the upload's status for your test conversion. | The status is the platform's own answer, saved as it came. A made-up click ID is expected to be refused. | Read the reason in the delivery ledger.   |

Steps 12 and 13 need real accounts. Step 12 was run once on 5 December 2026, with the server event sent by a one-off
script ([live checks](../evidence/live-2026-12/README.md)). Step 13 has **not been run**.

## D. After a week

Run `sql/diagnostics/06-click-capture-by-day.sql` and `07-consent-by-day.sql`. Note the normal share of leads
with a click ID. That number sets the alert limit.

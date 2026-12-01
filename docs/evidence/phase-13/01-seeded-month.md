# Reconciliation, click dates 2026-11-01 to 2026-11-30 (UTC)

**Unexplained gap: 0**

Run 15c7b9c2-1208-47f6-aad3-a632aa6faa82, made 2026-11-30T23:00:00.000Z. Counting rules recon-2, routing rules routing-2.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 190   | 122    | 68       | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 153   | 136    | 16       | 1               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 136   | 82     | 30       | 24              | 0           |
| stage_events      | all         | CRM change: recorded as a conversion?                                      | 158   | 121    | 37       | 0               | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 274   | 119    | 154      | 1               | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 274   | 67     | 206      | 1               | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 119   | 119    | 0        | 0               | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 67    | 62     | 0        | 5               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 119   | 114    | 0        | 5               | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 62    | 62     | 0        | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason                       | Rule      | In plain words                                                                                                                          |
| ----------------- | ----------- | ----- | ---------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| sessions          | all         | 68    | no_form_submission           | recon-2   | The visit ended without a form.                                                                                                         |
| leads             | all         | 4     | no_hubspot_portal_configured | recon-2   | The form isn't set up to write to HubSpot.                                                                                              |
| leads             | all         | 12    | repeat_submission            | recon-2   | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| hubspot_contacts  | all         | 30    | not_qualified                | recon-2   | The lead was triaged as not qualified, so no stage follows.                                                                             |
| stage_events      | all         | 4     | already_counted              | recon-2   | The same stage was already counted once for this lead.                                                                                  |
| stage_events      | all         | 25    | correction_candidate         | signal-1  | Marked spam or duplicate: it feeds corrections, not a new conversion.                                                                   |
| stage_events      | all         | 2     | deal_contact_unclear         | signal-1  | The deal has no contact, or several: we don't guess who converted.                                                                      |
| stage_events      | all         | 2     | no_rule_for_change           | signal-1  | This CRM change isn't a conversion in the signal design.                                                                                |
| stage_events      | all         | 4     | not_a_sales_outcome          | signal-1  | The stage was set by software, not by a person or the sales simulator.                                                                  |
| conversion_events | google      | 6     | consent_denied               | routing-2 | The visitor refused ad data sharing.                                                                                                    |
| conversion_events | google      | 7     | consent_unspecified          | routing-2 | No consent answer is on record.                                                                                                         |
| conversion_events | google      | 39    | no_click_id                  | routing-2 | No ad click ID was captured, so no platform can be told.                                                                                |
| conversion_events | google      | 98    | no_own_click_id              | routing-2 | The click came from another platform; we never claim another channel's conversion.                                                      |
| conversion_events | google      | 4     | repeat_submission            | routing-2 | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| conversion_events | meta        | 10    | consent_denied               | routing-2 | The visitor refused ad data sharing.                                                                                                    |
| conversion_events | meta        | 4     | gpc_no_location              | routing-2 | The browser sent Global Privacy Control and we store no location, so nothing is sent.                                                   |
| conversion_events | meta        | 39    | no_click_id                  | routing-2 | No ad click ID was captured, so no platform can be told.                                                                                |
| conversion_events | meta        | 136   | no_own_click_id              | routing-2 | The click came from another platform; we never claim another channel's conversion.                                                      |
| conversion_events | meta        | 6     | repeat_submission            | routing-2 | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| conversion_events | meta        | 11    | sensitive_website_event      | routing-2 | A sensitive site sends no website event to this platform.                                                                               |

## Lost or pending

| Hop               | Destination | Count | Reason                       | In plain words                                                                 | What to do                                                   |
| ----------------- | ----------- | ----- | ---------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| leads             | all         | 1     | contact_upsert_dead_lettered | Writing the contact to HubSpot failed every retry.                             | Fix the cause, then: pnpm ops replay --queue hubspot-upsert. |
| hubspot_contacts  | all         | 24    | no_stage_change_yet          | No sales stage change has arrived for this contact yet.                        | Wait, or ask sales whether the pipeline is being updated.    |
| conversion_events | google      | 1     | dead_lettered                | Sending failed every retry and the job is parked.                              | Fix the cause, then replay the dead-letter queue.            |
| conversion_events | meta        | 1     | dead_lettered                | Sending failed every retry and the job is parked.                              | Fix the cause, then replay the dead-letter queue.            |
| sent              | meta        | 5     | rejected:bad_data            | The platform refused the event. The data itself was refused.                   | Fix the record, then redeliver.                              |
| platform_status   | google      | 2     | partial                      | The platform processed only part of the request.                               | Read the status answer in the ledger.                        |
| platform_status   | google      | 3     | rejected_in_processing       | The platform accepted the request, then refused the event while processing it. | Read the status answer in the ledger.                        |

## Unexplained

None.

## Immature days

A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.

| Action       | Immature click dates | From       | To         |
| ------------ | -------------------- | ---------- | ---------- |
| admit        | 2                    | 2026-11-08 | 2026-11-20 |
| all          | 8                    | 2026-11-23 | 2026-11-30 |
| closed_won   | 5                    | 2026-11-04 | 2026-11-14 |
| lead         | 2                    | 2026-11-29 | 2026-11-30 |
| mql          | 1                    | 2026-11-29 | 2026-11-29 |
| showed       | 9                    | 2026-11-16 | 2026-11-30 |
| sql_accepted | 3                    | 2026-11-23 | 2026-11-25 |
| verified     | 1                    | 2026-11-24 | 2026-11-24 |

## Match quality, as sent

Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,
and never to Google (ADR 0004).

| Destination | Conversions | Sent | Own click ID | fbc  | fbp | Email | Phone | Email or phone |
| ----------- | ----------- | ---- | ------------ | ---- | --- | ----- | ----- | -------------- |
| google      | 274         | 119  | 100%         | 0%   | 0%  | 0%    | 0%    | 0%             |
| meta        | 274         | 67   | 100%         | 100% | 96% | 96%   | 96%   | 96%            |

## Lag by stage (median / 90th percentile)

| Action         | Conversions | Click to stage        | Lead to stage          | Stage to first send  |
| -------------- | ----------- | --------------------- | ---------------------- | -------------------- |
| admit          | 2           | 9.8 d / 9.8 d (n=1)   | 9.7 d / 9.8 d (n=2)    | 0.1 h / 0.1 h (n=1)  |
| closed_won     | 5           | 12.9 d / 15.6 d (n=5) | 12.8 d / 15.6 d (n=5)  | 0.1 h / 0.2 h (n=5)  |
| lead           | 153         | 0.1 h / 0.1 h (n=121) | 0 h / 0 h (n=153)      | 5.9 h / 9.3 h (n=90) |
| mql            | 47          | 16.4 h / 23 h (n=38)  | 17.8 h / 23 h (n=47)   | 0 h / 0.1 h (n=35)   |
| qualified_call | 10          | 19.2 h / 21.7 h (n=9) | 19.1 h / 21.5 h (n=10) | 0 h / 0.1 h (n=8)    |
| showed         | 23          | 6.5 d / 7.6 d (n=18)  | 5.9 d / 7.5 d (n=23)   | 0.1 h / 0.2 h (n=18) |
| sql_accepted   | 26          | 43 h / 2.6 d (n=23)   | 40.2 h / 2.7 d (n=26)  | 0.1 h / 0.1 h (n=23) |
| verified       | 8           | 45.6 h / 2.9 d (n=7)  | 45.3 h / 2.8 d (n=8)   | 0.1 h / 0.1 h (n=6)  |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

| Destination | Latest answer               | Count |
| ----------- | --------------------------- | ----- |
| google      | FAILED                      | 3     |
| google      | PARTIAL_SUCCESS             | 2     |
| google      | SUCCESS                     | 114   |
| meta        | HTTP 200, events_received 1 | 62    |
| meta        | HTTP 400                    | 5     |

## Agent runs and corrections

Leads: 153. Without any agent run: 153 (136 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

Simulated: {"visitors":225,"leads":141,"repeats":12,"noPortal":4,"upsertFailures":1,"deliveryFailures":1}

# Reconciliation, click dates 2026-11-25 to 2026-11-30 (UTC)

**Unexplained gap: 0**

Run 77a05a07-0043-4f8f-a7b7-0633cba9cfbd, made 2026-12-01T03:34:53.025Z. Counting rules recon-1, routing rules routing-1.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 27602 | 18010  | 9592     | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 24120 | 22337  | 1783     | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 22337 | 15566  | 3992     | 2779            | 0           |
| stage_events      | all         | HubSpot change: recorded as a conversion?                                  | 31481 | 25829  | 5652     | 0               | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 49949 | 19608  | 30306    | 35              | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 49949 | 10975  | 38937    | 37              | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 19608 | 19598  | 0        | 10              | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 10975 | 10970  | 0        | 5               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 19598 | 19476  | 0        | 122             | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 10970 | 10970  | 0        | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason                       | Rule      | In plain words                                                                                 |
| ----------------- | ----------- | ----- | ---------------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| sessions          | all         | 9592  | no_form_submission           | recon-1   | The visit ended without a form.                                                                |
| leads             | all         | 673   | no_hubspot_portal_configured | recon-1   | The form isn't set up to write to HubSpot.                                                     |
| leads             | all         | 1110  | repeat_submission            | recon-1   | The same person sent the form again. HubSpot has one contact, which belongs to the first lead. |
| hubspot_contacts  | all         | 3992  | not_qualified                | recon-1   | The lead was triaged as not qualified, so no stage follows.                                    |
| stage_events      | all         | 1349  | already_counted              | recon-1   | The same stage was already counted once for this lead.                                         |
| stage_events      | all         | 4303  | correction_candidate         | signal-1  | Marked spam or duplicate: it feeds corrections, not a new conversion.                          |
| conversion_events | google      | 3098  | consent_denied               | routing-1 | The visitor refused ad data sharing.                                                           |
| conversion_events | google      | 2376  | consent_unspecified          | routing-1 | No consent answer is on record.                                                                |
| conversion_events | google      | 7351  | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | google      | 17481 | no_own_click_id              | routing-1 | The click came from another platform; we never claim another channel's conversion.             |
| conversion_events | meta        | 1846  | consent_denied               | routing-1 | The visitor refused ad data sharing.                                                           |
| conversion_events | meta        | 1558  | consent_unspecified          | routing-1 | No consent answer is on record.                                                                |
| conversion_events | meta        | 1013  | gpc_no_location              | routing-1 | The browser sent Global Privacy Control and we store no location, so nothing is sent.          |
| conversion_events | meta        | 7349  | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | meta        | 25084 | no_own_click_id              | routing-1 | The click came from another platform; we never claim another channel's conversion.             |
| conversion_events | meta        | 2087  | sensitive_website_event      | routing-1 | A sensitive site sends no website event to this platform.                                      |

## Lost or pending

| Hop               | Destination | Count | Reason                 | In plain words                                                                 | What to do                                                |
| ----------------- | ----------- | ----- | ---------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| hubspot_contacts  | all         | 2779  | no_stage_change_yet    | No sales stage change has arrived for this contact yet.                        | Wait, or ask sales whether the pipeline is being updated. |
| conversion_events | google      | 30    | dead_lettered:bad_data | Sending failed every retry and the job is parked. The data itself was refused. | Fix the record, then redeliver.                           |
| conversion_events | google      | 5     | not_yet_processed      | The conversion is waiting for its first send.                                  | Check that the sweeper or local worker is running.        |
| conversion_events | meta        | 34    | dead_lettered:bad_data | Sending failed every retry and the job is parked. The data itself was refused. | Fix the record, then redeliver.                           |
| conversion_events | meta        | 3     | not_yet_processed      | The conversion is waiting for its first send.                                  | Check that the sweeper or local worker is running.        |
| sent              | google      | 1     | dead_lettered:bad_data | Sending failed every retry and the job is parked. The data itself was refused. | Fix the record, then redeliver.                           |
| sent              | google      | 9     | rejected:bad_data      | The platform refused the event. The data itself was refused.                   | Fix the record, then redeliver.                           |
| sent              | meta        | 5     | rejected:bad_data      | The platform refused the event. The data itself was refused.                   | Fix the record, then redeliver.                           |
| platform_status   | google      | 55    | partial                | The platform processed only part of the request.                               | Read the status answer in the ledger.                     |
| platform_status   | google      | 67    | rejected_in_processing | The platform accepted the request, then refused the event while processing it. | Read the status answer in the ledger.                     |

## Unexplained

None.

## Immature days

A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.

| Action         | Immature click dates | From       | To         |
| -------------- | -------------------- | ---------- | ---------- |
| admit          | 6                    | 2026-11-25 | 2026-11-30 |
| all            | 6                    | 2026-11-25 | 2026-11-30 |
| closed_won     | 6                    | 2026-11-25 | 2026-11-30 |
| lead           | 1                    | 2026-11-30 | 2026-11-30 |
| mql            | 3                    | 2026-11-28 | 2026-11-30 |
| qualified_call | 3                    | 2026-11-28 | 2026-11-30 |
| showed         | 6                    | 2026-11-25 | 2026-11-30 |
| sql_accepted   | 6                    | 2026-11-25 | 2026-11-30 |
| verified       | 6                    | 2026-11-25 | 2026-11-30 |

## Match quality, as sent

Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,
and never to Google (routing-1).

| Destination | Conversions | Sent  | Own click ID | fbc  | fbp | Email | Phone | Email or phone |
| ----------- | ----------- | ----- | ------------ | ---- | --- | ----- | ----- | -------------- |
| google      | 49949       | 19605 | 100%         | 0%   | 0%  | 0%    | 0%    | 0%             |
| meta        | 49949       | 10975 | 100%         | 100% | 85% | 85%   | 85%   | 85%            |

## Lag by stage (median / 90th percentile)

| Action         | Conversions | Click to stage           | Lead to stage            | Stage to first send     |
| -------------- | ----------- | ------------------------ | ------------------------ | ----------------------- |
| admit          | 572         | 2.9 d / 4.6 d (n=428)    | 2.8 d / 4.6 d (n=572)    | 12.5 h / 19.9 h (n=374) |
| closed_won     | 1485        | 2.7 d / 4.7 d (n=1124)   | 2.7 d / 4.7 d (n=1485)   | 11.6 h / 20 h (n=968)   |
| lead           | 24120       | 0.1 h / 0.1 h (n=17891)  | 0 h / 0 h (n=24120)      | 3.3 d / 5.4 d (n=13983) |
| mql            | 8377        | 7.9 h / 13.2 h (n=6257)  | 7.8 h / 13.1 h (n=8377)  | 2.9 d / 4.9 d (n=5390)  |
| qualified_call | 2886        | 7.8 h / 13.1 h (n=2118)  | 7.6 h / 13 h (n=2886)    | 3 d / 4.9 d (n=1849)    |
| showed         | 5149        | 46.3 h / 3.3 d (n=3826)  | 46.2 h / 3.3 d (n=5149)  | 30.9 h / 2.2 d (n=3299) |
| sql_accepted   | 5464        | 27 h / 45.9 h (n=4069)   | 26.7 h / 45.8 h (n=5464) | 2.1 d / 3.6 d (n=3493)  |
| verified       | 1896        | 27.2 h / 45.9 h (n=1400) | 27.2 h / 45.7 h (n=1896) | 2.1 d / 3.6 d (n=1224)  |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

| Destination | Latest answer               | Count |
| ----------- | --------------------------- | ----- |
| google      | FAILED                      | 67    |
| google      | HTTP 400                    | 6     |
| google      | HTTP 429                    | 1     |
| google      | PARTIAL_SUCCESS             | 55    |
| google      | SUCCESS                     | 19476 |
| meta        | HTTP 200, events_received 1 | 10970 |
| meta        | HTTP 400                    | 5     |

## Agent runs and corrections

Leads: 24120. Without any agent run: 24120 (22337 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

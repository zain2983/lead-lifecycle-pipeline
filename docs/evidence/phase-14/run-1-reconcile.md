# Reconciliation, click dates 2026-11-25 to 2026-11-30 (UTC)

**Unexplained gap: 0**

Run 568152b1-5200-4115-8410-af97d607f0d5, made 2026-12-01T03:10:53.013Z. Counting rules recon-1, routing rules routing-1.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 27631 | 18059  | 9572     | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 24256 | 22436  | 1820     | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 22436 | 15669  | 4078     | 2689            | 0           |
| stage_events      | all         | HubSpot change: recorded as a conversion?                                  | 31465 | 25685  | 5780     | 0               | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 49941 | 19511  | 30416    | 14              | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 49941 | 11088  | 38831    | 22              | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 19511 | 19498  | 0        | 13              | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 11088 | 11084  | 0        | 4               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 19498 | 19377  | 0        | 121             | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 11084 | 11084  | 0        | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason                       | Rule      | In plain words                                                                                 |
| ----------------- | ----------- | ----- | ---------------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| sessions          | all         | 9572  | no_form_submission           | recon-1   | The visit ended without a form.                                                                |
| leads             | all         | 709   | no_hubspot_portal_configured | recon-1   | The form isn't set up to write to HubSpot.                                                     |
| leads             | all         | 1111  | repeat_submission            | recon-1   | The same person sent the form again. HubSpot has one contact, which belongs to the first lead. |
| hubspot_contacts  | all         | 4078  | not_qualified                | recon-1   | The lead was triaged as not qualified, so no stage follows.                                    |
| stage_events      | all         | 1310  | already_counted              | recon-1   | The same stage was already counted once for this lead.                                         |
| stage_events      | all         | 4470  | correction_candidate         | signal-1  | Marked spam or duplicate: it feeds corrections, not a new conversion.                          |
| conversion_events | google      | 3002  | consent_denied               | routing-1 | The visitor refused ad data sharing.                                                           |
| conversion_events | google      | 2430  | consent_unspecified          | routing-1 | No consent answer is on record.                                                                |
| conversion_events | google      | 7408  | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | google      | 17576 | no_own_click_id              | routing-1 | The click came from another platform; we never claim another channel's conversion.             |
| conversion_events | meta        | 1825  | consent_denied               | routing-1 | The visitor refused ad data sharing.                                                           |
| conversion_events | meta        | 1502  | consent_unspecified          | routing-1 | No consent answer is on record.                                                                |
| conversion_events | meta        | 962   | gpc_no_location              | routing-1 | The browser sent Global Privacy Control and we store no location, so nothing is sent.          |
| conversion_events | meta        | 7404  | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | meta        | 24945 | no_own_click_id              | routing-1 | The click came from another platform; we never claim another channel's conversion.             |
| conversion_events | meta        | 2193  | sensitive_website_event      | routing-1 | A sensitive site sends no website event to this platform.                                      |

## Lost or pending

| Hop               | Destination | Count | Reason                 | In plain words                                                                 | What to do                                                |
| ----------------- | ----------- | ----- | ---------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------- |
| hubspot_contacts  | all         | 2689  | no_stage_change_yet    | No sales stage change has arrived for this contact yet.                        | Wait, or ask sales whether the pipeline is being updated. |
| conversion_events | google      | 10    | dead_lettered:bad_data | Sending failed every retry and the job is parked. The data itself was refused. | Fix the record, then redeliver.                           |
| conversion_events | google      | 4     | not_yet_processed      | The conversion is waiting for its first send.                                  | Check that the sweeper or local worker is running.        |
| conversion_events | meta        | 19    | dead_lettered:bad_data | Sending failed every retry and the job is parked. The data itself was refused. | Fix the record, then redeliver.                           |
| conversion_events | meta        | 3     | not_yet_processed      | The conversion is waiting for its first send.                                  | Check that the sweeper or local worker is running.        |
| sent              | google      | 13    | rejected:bad_data      | The platform refused the event. The data itself was refused.                   | Fix the record, then redeliver.                           |
| sent              | meta        | 4     | rejected:bad_data      | The platform refused the event. The data itself was refused.                   | Fix the record, then redeliver.                           |
| platform_status   | google      | 65    | partial                | The platform processed only part of the request.                               | Read the status answer in the ledger.                     |
| platform_status   | google      | 56    | rejected_in_processing | The platform accepted the request, then refused the event while processing it. | Read the status answer in the ledger.                     |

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
| google      | 49941       | 19506 | 100%         | 0%   | 0%  | 0%    | 0%    | 0%             |
| meta        | 49941       | 11088 | 100%         | 100% | 85% | 85%   | 85%   | 85%            |

## Lag by stage (median / 90th percentile)

| Action         | Conversions | Click to stage           | Lead to stage            | Stage to first send     |
| -------------- | ----------- | ------------------------ | ------------------------ | ----------------------- |
| admit          | 535         | 2.8 d / 4.7 d (n=401)    | 2.8 d / 4.7 d (n=535)    | 12.4 h / 20.1 h (n=341) |
| closed_won     | 1473        | 2.8 d / 4.6 d (n=1091)   | 2.7 d / 4.6 d (n=1473)   | 12.1 h / 19.8 h (n=960) |
| lead           | 24256       | 0.1 h / 0.1 h (n=18016)  | 0 h / 0 h (n=24256)      | 3.2 d / 5.4 d (n=14069) |
| mql            | 8342        | 7.9 h / 13.1 h (n=6194)  | 7.8 h / 13.1 h (n=8342)  | 3 d / 4.9 d (n=5375)    |
| qualified_call | 2857        | 8 h / 13.1 h (n=2129)    | 7.8 h / 13.1 h (n=2857)  | 3 d / 4.9 d (n=1846)    |
| showed         | 5166        | 47.2 h / 3.3 d (n=3840)  | 47 h / 3.3 d (n=5166)    | 32 h / 2.2 d (n=3312)   |
| sql_accepted   | 5450        | 27.2 h / 45.7 h (n=4034) | 27.1 h / 45.7 h (n=5450) | 2.1 d / 3.5 d (n=3502)  |
| verified       | 1862        | 27.7 h / 45.9 h (n=1392) | 27.4 h / 45.9 h (n=1862) | 2.1 d / 3.6 d (n=1189)  |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

| Destination | Latest answer               | Count |
| ----------- | --------------------------- | ----- |
| google      | FAILED                      | 56    |
| google      | HTTP 400                    | 8     |
| google      | PARTIAL_SUCCESS             | 65    |
| google      | SUCCESS                     | 19377 |
| meta        | HTTP 200, events_received 1 | 11084 |
| meta        | HTTP 400                    | 4     |

## Agent runs and corrections

Leads: 24256. Without any agent run: 24256 (22436 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

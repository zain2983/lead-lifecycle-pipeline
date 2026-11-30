# Reconciliation, click dates 2026-11-29 to 2026-11-29 (UTC)

**Unexplained gap: 0**

Run 94a76cf4-fdbd-4157-b9e5-979e0be323ed, made 2026-11-29T23:00:00.000Z. Counting rules recon-1, routing rules routing-1.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 23    | 16     | 7        | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 20    | 20     | 0        | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 20    | 0      | 0        | 20              | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 20    | 6      | 14       | 0               | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 20    | 5      | 15       | 0               | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 6     | 6      | 0        | 0               | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 5     | 5      | 0        | 0               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 6     | 6      | 0        | 0               | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 5     | 5      | 0        | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason                  | Rule      | In plain words                                                                     |
| ----------------- | ----------- | ----- | ----------------------- | --------- | ---------------------------------------------------------------------------------- |
| sessions          | all         | 7     | no_form_submission      | recon-1   | The visit ended without a form.                                                    |
| conversion_events | google      | 5     | no_click_id             | routing-1 | No ad click ID was captured, so no platform can be told.                           |
| conversion_events | google      | 9     | no_own_click_id         | routing-1 | The click came from another platform; we never claim another channel's conversion. |
| conversion_events | meta        | 1     | consent_denied          | routing-1 | The visitor refused ad data sharing.                                               |
| conversion_events | meta        | 5     | no_click_id             | routing-1 | No ad click ID was captured, so no platform can be told.                           |
| conversion_events | meta        | 6     | no_own_click_id         | routing-1 | The click came from another platform; we never claim another channel's conversion. |
| conversion_events | meta        | 3     | sensitive_website_event | routing-1 | A sensitive site sends no website event to this platform.                          |

## Lost or pending

| Hop              | Destination | Count | Reason              | In plain words                                          | What to do                                                |
| ---------------- | ----------- | ----- | ------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| hubspot_contacts | all         | 20    | no_stage_change_yet | No sales stage change has arrived for this contact yet. | Wait, or ask sales whether the pipeline is being updated. |

## Unexplained

None.

## Immature days

A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.

| Action | Immature click dates | From       | To         |
| ------ | -------------------- | ---------- | ---------- |
| all    | 1                    | 2026-11-29 | 2026-11-29 |
| lead   | 1                    | 2026-11-29 | 2026-11-29 |

## Match quality, as sent

Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,
and never to Google (routing-1).

| Destination | Conversions | Sent | Own click ID | fbc  | fbp  | Email | Phone | Email or phone |
| ----------- | ----------- | ---- | ------------ | ---- | ---- | ----- | ----- | -------------- |
| google      | 20          | 6    | 100%         | 0%   | 0%   | 0%    | 0%    | 0%             |
| meta        | 20          | 5    | 100%         | 100% | 100% | 100%  | 100%  | 100%           |

## Lag by stage (median / 90th percentile)

| Action | Conversions | Click to stage       | Lead to stage    | Stage to first send   |
| ------ | ----------- | -------------------- | ---------------- | --------------------- |
| lead   | 20          | 0.1 h / 0.1 h (n=15) | 0 h / 0 h (n=20) | 8.4 h / 11.2 h (n=11) |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

| Destination | Latest answer               | Count |
| ----------- | --------------------------- | ----- |
| google      | SUCCESS                     | 6     |
| meta        | HTTP 200, events_received 1 | 5     |

## Agent runs and corrections

Leads: 20. Without any agent run: 20 (20 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

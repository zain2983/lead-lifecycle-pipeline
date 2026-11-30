# Reconciliation, click dates 2026-11-26 to 2026-11-26 (UTC)

**Unexplained gap: 0**

Run 158b1001-4ade-485d-bf33-acfb80003092, made 2026-11-26T23:00:00.000Z. Counting rules recon-1, routing rules routing-1.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                         | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | ----------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                           | 22    | 9      | 13       | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                    | 17    | 15     | 2        | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?  | 15    | 0      | 0        | 15              | 0           |
| conversion_events | google      | conversion × destination: released for sending? | 17    | 0      | 17       | 0               | 0           |
| conversion_events | meta        | conversion × destination: released for sending? | 17    | 0      | 17       | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason             | Rule      | In plain words                                                                                 |
| ----------------- | ----------- | ----- | ------------------ | --------- | ---------------------------------------------------------------------------------------------- |
| sessions          | all         | 13    | no_form_submission | recon-1   | The visit ended without a form.                                                                |
| leads             | all         | 2     | repeat_submission  | recon-1   | The same person sent the form again. HubSpot has one contact, which belongs to the first lead. |
| conversion_events | google      | 17    | no_click_id        | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | meta        | 17    | no_click_id        | routing-1 | No ad click ID was captured, so no platform can be told.                                       |

## Lost or pending

| Hop              | Destination | Count | Reason              | In plain words                                          | What to do                                                |
| ---------------- | ----------- | ----- | ------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| hubspot_contacts | all         | 15    | no_stage_change_yet | No sales stage change has arrived for this contact yet. | Wait, or ask sales whether the pipeline is being updated. |

## Unexplained

None.

## Immature days

A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.

| Action | Immature click dates | From       | To         |
| ------ | -------------------- | ---------- | ---------- |
| all    | 1                    | 2026-11-26 | 2026-11-26 |
| lead   | 1                    | 2026-11-26 | 2026-11-26 |

## Match quality, as sent

Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,
and never to Google (routing-1).

| Destination | Conversions | Sent | Own click ID | fbc | fbp | Email | Phone | Email or phone |
| ----------- | ----------- | ---- | ------------ | --- | --- | ----- | ----- | -------------- |
| google      | 17          | 0    | -            | -   | -   | -     | -     | -              |
| meta        | 17          | 0    | -            | -   | -   | -     | -     | -              |

## Lag by stage (median / 90th percentile)

| Action | Conversions | Click to stage | Lead to stage    | Stage to first send |
| ------ | ----------- | -------------- | ---------------- | ------------------- |
| lead   | 17          | - / - (n=0)    | 0 h / 0 h (n=17) | - / - (n=0)         |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

None.

## Agent runs and corrections

Leads: 17. Without any agent run: 17 (15 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

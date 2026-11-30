# Reconciliation, click dates 2026-11-26 to 2026-11-27 (UTC)

**Unexplained gap: 0**

Run (not stored), made 2026-11-29T23:00:00.000Z. Counting rules recon-1, routing rules routing-1.

## Hop by hop

Each row asks one question of the records that reach that hop. Passed + excluded + lost + unexplained
= total.

| Hop               | Destination | Counted                                         | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | ----------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                           | 44    | 25     | 19       | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                    | 41    | 36     | 5        | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?  | 36    | 26     | 8        | 2               | 0           |
| stage_events      | all         | HubSpot change: recorded as a conversion?       | 38    | 26     | 12       | 0               | 0           |
| conversion_events | google      | conversion × destination: released for sending? | 67    | 0      | 67       | 0               | 0           |
| conversion_events | meta        | conversion × destination: released for sending? | 67    | 0      | 67       | 0               | 0           |

## Excluded by policy

| Hop               | Destination | Count | Reason                       | Rule      | In plain words                                                                                 |
| ----------------- | ----------- | ----- | ---------------------------- | --------- | ---------------------------------------------------------------------------------------------- |
| sessions          | all         | 19    | no_form_submission           | recon-1   | The visit ended without a form.                                                                |
| leads             | all         | 1     | no_hubspot_portal_configured | recon-1   | The form isn't set up to write to HubSpot.                                                     |
| leads             | all         | 4     | repeat_submission            | recon-1   | The same person sent the form again. HubSpot has one contact, which belongs to the first lead. |
| hubspot_contacts  | all         | 8     | not_qualified                | recon-1   | The lead was triaged as not qualified, so no stage follows.                                    |
| stage_events      | all         | 1     | already_counted              | recon-1   | The same stage was already counted once for this lead.                                         |
| stage_events      | all         | 7     | correction_candidate         | signal-1  | Marked spam or duplicate: it feeds corrections, not a new conversion.                          |
| stage_events      | all         | 3     | no_rule_for_change           | signal-1  | This HubSpot change isn't a conversion in the signal design.                                   |
| stage_events      | all         | 1     | not_a_sales_outcome          | signal-1  | The stage was set by software, not by a person or the sales simulator.                         |
| conversion_events | google      | 67    | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |
| conversion_events | meta        | 67    | no_click_id                  | routing-1 | No ad click ID was captured, so no platform can be told.                                       |

## Lost or pending

| Hop              | Destination | Count | Reason              | In plain words                                          | What to do                                                |
| ---------------- | ----------- | ----- | ------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| hubspot_contacts | all         | 2     | no_stage_change_yet | No sales stage change has arrived for this contact yet. | Wait, or ask sales whether the pipeline is being updated. |

## Unexplained

None.

## Immature days

A day is immature for an action while the action's usual delay hasn't passed: counts may still rise.

| Action         | Immature click dates | From       | To         |
| -------------- | -------------------- | ---------- | ---------- |
| all            | 2                    | 2026-11-26 | 2026-11-27 |
| mql            | 2                    | 2026-11-26 | 2026-11-27 |
| qualified_call | 2                    | 2026-11-26 | 2026-11-27 |
| sql_accepted   | 2                    | 2026-11-26 | 2026-11-27 |
| verified       | 1                    | 2026-11-26 | 2026-11-26 |

## Match quality, as sent

Share of sent requests that carried each identifier. Email and phone are sent hashed, only with consent,
and never to Google (routing-1).

| Destination | Conversions | Sent | Own click ID | fbc | fbp | Email | Phone | Email or phone |
| ----------- | ----------- | ---- | ------------ | --- | --- | ----- | ----- | -------------- |
| google      | 67          | 0    | -            | -   | -   | -     | -     | -              |
| meta        | 67          | 0    | -            | -   | -   | -     | -     | -              |

## Lag by stage (median / 90th percentile)

| Action         | Conversions | Click to stage | Lead to stage          | Stage to first send |
| -------------- | ----------- | -------------- | ---------------------- | ------------------- |
| lead           | 41          | - / - (n=0)    | 0 h / 0 h (n=41)       | - / - (n=0)         |
| mql            | 15          | - / - (n=0)    | 18.9 h / 21.5 h (n=15) | - / - (n=0)         |
| qualified_call | 4           | - / - (n=0)    | 18.1 h / 19.1 h (n=4)  | - / - (n=0)         |
| sql_accepted   | 6           | - / - (n=0)    | 35.8 h / 2.8 d (n=6)   | - / - (n=0)         |
| verified       | 1           | - / - (n=0)    | 18.6 h / 18.6 h (n=1)  | - / - (n=0)         |

## Platform status, in the platform's own words

Synthetic clicks can't be checked in an Ads screen, so this is only what the destination answered.

None.

## Agent runs and corrections

Leads: 41. Without any agent run: 41 (36 of them have a HubSpot contact).

Corrections: none recorded for these conversions.

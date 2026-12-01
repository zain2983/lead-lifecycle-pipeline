# Measurement check, conversions of 2026-11-01 to 2026-11-30 (30 days, UTC)

Made 2026-11-30T23:00:00.000Z. Plan measurement-1, values signal-1. Requests by mode: ingest 100, test_event 63, validate_only 58.

These are the ledger's counts, not a platform's report. A `test_event` or `validate_only` request, and
anything a local fake accepted, trains no bidding system. Counts pool every site, while the guidance is
per account, ad set or campaign: below it is certainly too few; at or above it proves nothing for any one
campaign.

## What to do

| Destination | Action       | Plan      | Flag                | What was found                                                                                        | In plain words                                                          | What to do                                                                                                       |
| ----------- | ------------ | --------- | ------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| google      | sql_accepted | primary   | too_few_to_optimise | 4 accepted in 30 days, guidance 15. Earlier stages that meet it: lead.                                | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |
| google      | verified     | primary   | too_few_to_optimise | 4 accepted in 30 days, guidance 15. Earlier stages that meet it: lead.                                | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |
| meta        | lead         | primary   | too_few_to_optimise | 3 accepted in 7 days, guidance 50. It is the first stage: there is nothing earlier to optimise for.   | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |
| meta        | closed_won   | secondary | late_for_window     | 1 of 2 (50%) later than 7 days after the click                                                        | Conversions happened later after the click than the attribution window. | The platform won't credit them. Lengthen the window if the platform allows it, or optimise for an earlier stage. |
| microsoft   | sql_accepted | primary   | too_few_to_optimise | 5 accepted in 30 days, guidance 30. No earlier stage meets it either.                                 | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |
| microsoft   | verified     | primary   | too_few_to_optimise | 1 accepted in 30 days, guidance 30. No earlier stage meets it either.                                 | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |
| tiktok      | lead         | primary   | too_few_to_optimise | 13 accepted in 30 days, guidance 25. It is the first stage: there is nothing earlier to optimise for. | Fewer accepted conversions than the platform's volume guidance.         | Too few to optimise: keep it as secondary in the account, or optimise for an earlier stage.                      |

## Volume against the guidance

Accepted means the ledger's `accepted` state. `unknown` (sent, no answer) is never counted as accepted.

| Destination | Action         | Plan      | Recorded | Sent | Accepted | Unknown | Accepted in guidance period | Guidance        | Enough |
| ----------- | -------------- | --------- | -------- | ---- | -------- | ------- | --------------------------- | --------------- | ------ |
| google      | lead           | secondary | 130      | 32   | 29       | 0       | 29 in 30 d                  | 15 per account  | yes    |
| google      | mql            | secondary | 39       | 7    | 6        | 0       | 6 in 30 d                   | 15 per account  | no     |
| google      | qualified_call | secondary | 11       | 6    | 6        | 0       | 6 in 30 d                   | 15 per account  | no     |
| google      | sql_accepted   | primary   | 20       | 4    | 4        | 0       | 4 in 30 d                   | 15 per account  | no     |
| google      | verified       | primary   | 8        | 4    | 4        | 0       | 4 in 30 d                   | 15 per account  | no     |
| google      | showed         | secondary | 18       | 3    | 2        | 0       | 2 in 30 d                   | 15 per account  | no     |
| google      | closed_won     | secondary | 5        | 1    | 1        | 0       | 1 in 30 d                   | 15 per account  | no     |
| google      | admit          | secondary | 2        | 1    | 1        | 0       | 1 in 30 d                   | 15 per account  | no     |
| meta        | lead           | primary   | 130      | 14   | 11       | 0       | 3 in 7 d                    | 50 per ad set   | no     |
| meta        | mql            | secondary | 39       | 8    | 8        | 0       | 3 in 7 d                    | 50 per ad set   | no     |
| meta        | qualified_call | secondary | 11       | 1    | 0        | 0       | 0 in 7 d                    | 50 per ad set   | no     |
| meta        | sql_accepted   | secondary | 20       | 4    | 4        | 0       | 1 in 7 d                    | 50 per ad set   | no     |
| meta        | verified       | secondary | 8        | 0    | 0        | 0       | 0 in 7 d                    | 50 per ad set   | no     |
| meta        | showed         | secondary | 18       | 2    | 1        | 0       | 0 in 7 d                    | 50 per ad set   | no     |
| meta        | closed_won     | secondary | 5        | 2    | 2        | 0       | 1 in 7 d                    | 50 per ad set   | no     |
| meta        | admit          | secondary | 2        | 0    | 0        | 0       | 0 in 7 d                    | 50 per ad set   | no     |
| microsoft   | lead           | secondary | 130      | 21   | 19       | 0       | 19 in 30 d                  | 30 per campaign | no     |
| microsoft   | mql            | secondary | 39       | 7    | 7        | 0       | 7 in 30 d                   | 30 per campaign | no     |
| microsoft   | qualified_call | secondary | 11       | 1    | 1        | 0       | 1 in 30 d                   | 30 per campaign | no     |
| microsoft   | sql_accepted   | primary   | 20       | 5    | 5        | 0       | 5 in 30 d                   | 30 per campaign | no     |
| microsoft   | verified       | primary   | 8        | 1    | 1        | 0       | 1 in 30 d                   | 30 per campaign | no     |
| microsoft   | showed         | secondary | 18       | 5    | 5        | 0       | 5 in 30 d                   | 30 per campaign | no     |
| microsoft   | closed_won     | secondary | 5        | 1    | 1        | 0       | 1 in 30 d                   | 30 per campaign | no     |
| microsoft   | admit          | secondary | 2        | 0    | 0        | 0       | 0 in 30 d                   | 30 per campaign | no     |
| tiktok      | lead           | primary   | 130      | 13   | 13       | 0       | 13 in 30 d                  | 25 per campaign | no     |

## Values, lateness and match quality

Of sent conversions. Late: the conversion happened longer after the click than the plan's click window
(clicks refused as too old are included). Email and phone go out hashed, with consent, never to Google or
Microsoft. A conversion stores one click time (Google's where known, then Meta's, Microsoft's,
TikTok's), so a lead with two platforms' clicks is timed by the first.

| Destination | Action         | Value rule  | Values checked | Mismatched | Click window | Late / timed | No click time | Own click ID | Email or phone |
| ----------- | -------------- | ----------- | -------------- | ---------- | ------------ | ------------ | ------------- | ------------ | -------------- |
| google      | lead           | fixed_table | 32             | 0          | 90 d         | 0 / 32 (0%)  | 0             | 100%         | 0%             |
| google      | mql            | fixed_table | 7              | 0          | 90 d         | 0 / 7 (0%)   | 0             | 100%         | 0%             |
| google      | qualified_call | fixed_table | 6              | 0          | 90 d         | 0 / 6 (0%)   | 0             | 100%         | 0%             |
| google      | sql_accepted   | fixed_table | 4              | 0          | 90 d         | 0 / 4 (0%)   | 0             | 100%         | 0%             |
| google      | verified       | fixed_table | 4              | 0          | 90 d         | 0 / 4 (0%)   | 0             | 100%         | 0%             |
| google      | showed         | fixed_table | 3              | 0          | 90 d         | 0 / 3 (0%)   | 0             | 100%         | 0%             |
| google      | closed_won     | deal_amount | 1              | 0          | 90 d         | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| google      | admit          | fixed_table | 1              | 0          | 90 d         | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| meta        | lead           | fixed_table | 14             | 0          | 7 d          | 0 / 14 (0%)  | 0             | 100%         | 100%           |
| meta        | mql            | fixed_table | 8              | 0          | 7 d          | 0 / 8 (0%)   | 0             | 100%         | 100%           |
| meta        | qualified_call | fixed_table | 1              | 0          | 7 d          | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| meta        | sql_accepted   | fixed_table | 4              | 0          | 7 d          | 0 / 4 (0%)   | 0             | 100%         | 100%           |
| meta        | verified       | fixed_table | 0              | 0          | 7 d          | 0 / 0 (-)    | 0             | -            | -              |
| meta        | showed         | fixed_table | 2              | 0          | 7 d          | 0 / 2 (0%)   | 0             | 100%         | 100%           |
| meta        | closed_won     | deal_amount | 2              | 0          | 7 d          | 1 / 2 (50%)  | 0             | 100%         | 100%           |
| meta        | admit          | fixed_table | 0              | 0          | 7 d          | 0 / 0 (-)    | 0             | -            | -              |
| microsoft   | lead           | fixed_table | 21             | 0          | 90 d         | 0 / 21 (0%)  | 0             | 100%         | 0%             |
| microsoft   | mql            | fixed_table | 7              | 0          | 90 d         | 0 / 7 (0%)   | 0             | 100%         | 0%             |
| microsoft   | qualified_call | fixed_table | 1              | 0          | 90 d         | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| microsoft   | sql_accepted   | fixed_table | 5              | 0          | 90 d         | 0 / 5 (0%)   | 0             | 100%         | 0%             |
| microsoft   | verified       | fixed_table | 1              | 0          | 90 d         | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| microsoft   | showed         | fixed_table | 5              | 0          | 90 d         | 0 / 5 (0%)   | 0             | 100%         | 0%             |
| microsoft   | closed_won     | deal_amount | 1              | 0          | 90 d         | 0 / 1 (0%)   | 0             | 100%         | 0%             |
| microsoft   | admit          | fixed_table | 0              | 0          | 90 d         | 0 / 0 (-)    | 0             | -            | -              |
| tiktok      | lead           | fixed_table | 13             | 0          | 7 d          | 0 / 13 (0%)  | 0             | 100%         | 100%           |

## Why conversions weren't sent

| Destination | Action         | Count | Reason                  | In plain words                                                                                                                          |
| ----------- | -------------- | ----- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| google      | admit          | 1     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | closed_won     | 1     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| google      | closed_won     | 3     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | lead           | 3     | consent_denied          | The visitor refused ad data sharing.                                                                                                    |
| google      | lead           | 1     | consent_unspecified     | No consent answer is on record.                                                                                                         |
| google      | lead           | 15    | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| google      | lead           | 77    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | lead           | 2     | repeat_submission       | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| google      | mql            | 2     | consent_denied          | The visitor refused ad data sharing.                                                                                                    |
| google      | mql            | 5     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| google      | mql            | 25    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | qualified_call | 5     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | showed         | 1     | consent_denied          | The visitor refused ad data sharing.                                                                                                    |
| google      | showed         | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| google      | showed         | 12    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | sql_accepted   | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| google      | sql_accepted   | 14    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| google      | verified       | 4     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | admit          | 2     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | closed_won     | 1     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| meta        | closed_won     | 2     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | lead           | 3     | consent_unspecified     | No consent answer is on record.                                                                                                         |
| meta        | lead           | 1     | gpc_no_location         | The browser sent Global Privacy Control and we store no location, so nothing is sent.                                                   |
| meta        | lead           | 15    | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| meta        | lead           | 93    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | lead           | 4     | sensitive_website_event | A sensitive site sends no website event to this platform.                                                                               |
| meta        | mql            | 1     | consent_unspecified     | No consent answer is on record.                                                                                                         |
| meta        | mql            | 5     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| meta        | mql            | 25    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | qualified_call | 1     | gpc_no_location         | The browser sent Global Privacy Control and we store no location, so nothing is sent.                                                   |
| meta        | qualified_call | 9     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | showed         | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| meta        | showed         | 14    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | sql_accepted   | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| meta        | sql_accepted   | 14    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| meta        | verified       | 1     | gpc_no_location         | The browser sent Global Privacy Control and we store no location, so nothing is sent.                                                   |
| meta        | verified       | 7     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | admit          | 2     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | closed_won     | 1     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| microsoft   | closed_won     | 3     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | lead           | 3     | consent_denied          | The visitor refused ad data sharing.                                                                                                    |
| microsoft   | lead           | 1     | gpc_opt_out             | The browser sent Global Privacy Control and this platform has no way to be told, so nothing is sent.                                    |
| microsoft   | lead           | 15    | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| microsoft   | lead           | 89    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | lead           | 1     | repeat_submission       | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| microsoft   | mql            | 5     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| microsoft   | mql            | 27    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | qualified_call | 10    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | showed         | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| microsoft   | showed         | 11    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | sql_accepted   | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| microsoft   | sql_accepted   | 13    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| microsoft   | verified       | 7     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | admit          | 1     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | admit          | 1     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | closed_won     | 1     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| tiktok      | closed_won     | 4     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | lead           | 3     | consent_denied          | The visitor refused ad data sharing.                                                                                                    |
| tiktok      | lead           | 1     | consent_unspecified     | No consent answer is on record.                                                                                                         |
| tiktok      | lead           | 2     | gpc_no_location         | The browser sent Global Privacy Control and we store no location, so nothing is sent.                                                   |
| tiktok      | lead           | 15    | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| tiktok      | lead           | 86    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | lead           | 3     | repeat_submission       | The same person sent the form again. HubSpot keeps one contact (the first lead's), and one lead conversion per person per site is sent. |
| tiktok      | lead           | 7     | sensitive_website_event | A sensitive site sends no website event to this platform.                                                                               |
| tiktok      | mql            | 9     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | mql            | 5     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| tiktok      | mql            | 25    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | qualified_call | 2     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | qualified_call | 9     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | showed         | 5     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | showed         | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| tiktok      | showed         | 11    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | sql_accepted   | 5     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | sql_accepted   | 2     | no_click_id             | No ad click ID was captured, so no platform can be told.                                                                                |
| tiktok      | sql_accepted   | 13    | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |
| tiktok      | verified       | 2     | crm_stage_unsupported   | TikTok has no documented way to take a website lead's CRM stage with its click ID.                                                      |
| tiktok      | verified       | 6     | no_own_click_id         | The click came from another platform; we never claim another channel's conversion.                                                      |

## Never sent, by plan

| Destination | Action         | Reason                                                                                        |
| ----------- | -------------- | --------------------------------------------------------------------------------------------- |
| tiktok      | call           | A phone call isn't a web event, and only web events are built for TikTok.                     |
| tiktok      | mql            | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | qualified_call | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | sql_accepted   | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | verified       | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | showed         | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | closed_won     | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |
| tiktok      | admit          | TikTok has no documented way to take a website lead's CRM stage with its click ID (ADR 0016). |

## Not confirmed

- meta: **UNVERIFIED** Whether an advertiser can choose to count one or every conversion per click.
- meta: **UNVERIFIED** Which click definition an account has: Meta says some accounts still use the earlier one.
- microsoft: **UNVERIFIED** The goal's default conversion window (the pages read give only the range).
- tiktok: **UNVERIFIED** The current default window: 7-day click and 1-day view comes from a June 2022 announcement.
- tiktok: **UNVERIFIED** A minimum conversion volume within a stated period.
- tiktok: **UNVERIFIED** That Once is offered for a website lead event (the page names it for app installs and non-purchase app events).

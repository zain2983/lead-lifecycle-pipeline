# 0016. Microsoft Advertising and TikTok as destinations

- **Status:** accepted for building offline. **No account exists on either platform, no request has been made,
  and nothing here is proven live**
- **Date:** 2026-12-01. Platform pages read the same day
- **Versions:** routing `routing-3` (`@repo/core`); Microsoft Campaign Management API v13 (REST); TikTok
  Events API 2.0 (`v1.3`)

## Context

Conversions went to Google and Meta only (ADRs 0004, 0005, 0011). This adds Microsoft Advertising (`microsoft`,
click ID `msclkid`) and TikTok (`tiktok`, click ID `ttclid`) under the same ledger, queues, error classes and
rules. **UNVERIFIED** marks anything no page we read states.

## Microsoft Advertising

### API and auth

- `POST https://campaign.api.bingads.microsoft.com/CampaignManagement/v13/OfflineConversions/Apply`, up to 1,000
  conversions; the answer holds `PartialErrors`
  ([ApplyOfflineConversions](https://learn.microsoft.com/en-us/advertising/campaign-management-service/applyofflineconversions?view=bingads-13)).
  We send one conversion per request.
- Headers `Authorization: Bearer …`, `CustomerAccountId`, `CustomerId`, `DeveloperToken` (same page).
- The access token comes from `https://login.microsoftonline.com/common/oauth2/v2.0/token` with a refresh token
  and the scope `https://ads.microsoft.com/msads.manage offline_access`
  ([get tokens](https://learn.microsoft.com/en-us/advertising/guides/authentication-oauth-get-tokens?view=bingads-13)).
  Microsoft identity only; the Google OAuth option isn't built. We send a client secret (a confidential app), and
  don't store a replacement refresh token if one is returned: **UNVERIFIED** how long the configured one lasts.
- An offline conversion goal must exist, with the same name we send, and be at least two hours old
  ([OfflineConversion](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversion?view=bingads-13)).

### What is sent

`MicrosoftClickId`, `ConversionName` (the goal's name), `ConversionTime` (UTC), `ConversionValue` and
`ConversionCurrencyCode` where there is a value (same page). Names follow Google's:
`synthetic_<stage>`, or `synthetic_stage_<n>` on a sensitive site.

**No email or phone, hashed or not.** The API accepts `HashedEmailAddress` and `HashedPhoneNumber` for enhanced
conversions (same page), with SHA-256 over an email trimmed, lowercased, without a `+…` suffix, without dots
before the `@` and without accents, and a phone in E.164
([enhanced conversions](https://help.ads.microsoft.com/apex/index/3/en/60178)). We hold the click ID, which is
enough to route (ADR 0005, R5), so we send nothing about the person; as with Google (ADR 0004). No hash is stored
for Microsoft.

### Timing

| Rule                                                               | Outcome                       | Source                                                                                                                                                 |
| ------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Conversion older than 90 days                                      | withhold `too_old`            | the operation fails ([OfflineConversion](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversion?view=bingads-13)) |
| Click older than 90 days, or conversion more than 90 days after it | withhold `click_expired`      | the goal's window is at most 90 days (same page)                                                                                                       |
| Conversion before its click                                        | withhold `event_before_click` | same page                                                                                                                                              |
| Click younger than **5 hours**                                     | wait (`click_too_recent`)     | [tracking offline conversions](https://help.ads.microsoft.com/apex/index/3/en/56852)                                                                   |

That help page says both "after an ad click you should wait an hour" and, among reasons for missing conversions,
"conversions are uploaded within five hours after an ad click". We take the longer. A goal's own window may be
shorter than 90 days (default 30): such a conversion is not counted by Microsoft, and we can't see the setting.

### Duplicates

There is no event ID. A conversion is its click ID, goal name and time: the same one sent again is ignored and
the first kept ([ApplyOfflineConversions](https://learn.microsoft.com/en-us/advertising/campaign-management-service/applyofflineconversions?view=bingads-13)).
So a retry sends the same three values, and the event time is never changed. A goal set to count `Unique` counts
only the first conversion after a click
([OfflineConversionGoal](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversiongoal?view=bingads-13)).

### Accepted and rejected

- `accepted`: HTTP 200 and no `PartialErrors`. It means the request was taken, **not** that a conversion was
  attributed: click IDs too old or from another account "still appear as having been uploaded successfully"
  (help page above). Later reasons are in the account's offline conversion error reporting, which we don't read.
- `rejected`: a [`BatchError`](https://learn.microsoft.com/en-us/advertising/campaign-management-service/batcherror?view=bingads-13)
  for our one row, or a fault
  ([`AdApiFaultDetail`](https://learn.microsoft.com/en-us/advertising/campaign-management-service/adapifaultdetail?view=bingads-13),
  [`ApiFaultDetail`](https://learn.microsoft.com/en-us/advertising/campaign-management-service/apifaultdetail?view=bingads-13)).
  **UNVERIFIED:** the REST fault's HTTP status and exact body.
- `unknown`: no answer, an unreadable 200, or a server error without a recognised code.

Classes, from [operation error codes](https://learn.microsoft.com/en-us/advertising/guides/operation-error-codes?view=bingads-13):

| Codes                                                                                       | Class                                             |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 117 `CallRateExceeded`                                                                      | `rate_limited`                                    |
| 105, 108, 109, 120, 126                                                                     | `auth`                                            |
| 106 `UserIsNotAuthorized`, 5606 goal name, 5613 not enabled, 5627 adjustments not supported | `config`                                          |
| 5600–5605, 5607–5611, 5614, 5616–5626 (our data)                                            | `bad_data`                                        |
| 5615 goal not accepting yet                                                                 | `retry_later`                                     |
| 0 `InternalError`, 5612 apply failed                                                        | `transient`                                       |
| anything else                                                                               | `unclassified` (HTTP 5xx: `transient`, `unknown`) |

### Corrections

Supported: [`ApplyOfflineConversionAdjustments`](https://learn.microsoft.com/en-us/advertising/campaign-management-service/applyofflineconversionadjustments?view=bingads-13)
(`…/OfflineConversionAdjustments/Apply`) with `AdjustmentType` `Retract` or `Restate`, found by click ID, goal
name and the original conversion time; `AdjustmentTime` is UTC, not before the conversion and not in the future;
`Restate` needs a value
([object](https://learn.microsoft.com/en-us/advertising/campaign-management-service/offlineconversionadjustment?view=bingads-13)).
The original conversion time must be within 90 days (same page).

Our choices, in the existing flow (prepare, a person approves, submit):

- Both kinds only while the ledger shows the original `accepted`, and 24 hours after it reached Microsoft (a
  conversion takes up to six hours to appear; an adjustment that finds nothing fails as
  `AdjustmentOriginalNotFound` in the error reporting).
- An original that was never sent gets no Microsoft item (delivery withholds the retracted lead's events from
  then on); one still `pending` or `unknown` waits; a refused one is `cannot_adjust_original_not_recorded`.
  `corrections check` has nothing to ask Microsoft.
- An answer without errors leaves the item `submitted`, never `applied`: the API doesn't say it matched.
- No restatement on a sensitive site (table values only). Consent is read again before a restatement; a
  retraction removes data and is sent whatever the consent now is.
- The click ID and time sent are those of the accepted original (the ledger's hash of account and goal name
  must match, and the click ID must still be on record).
- An unanswered adjustment is `unknown` and may be submitted again. **UNVERIFIED** how a repeat is answered
  (the error reporting lists `ConversionAlreadyRetracted`).

## TikTok

### API and auth

- `POST https://business-api.tiktok.com/open_api/v1.3/event/track/` with `Access-Token` and JSON:
  `event_source`, `event_source_id`, `data[]` (up to 1,000)
  ([report events](https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3)).
- The token is generated in Events Manager or by a developer app
  ([authentication](https://business-api.tiktok.com/portal/docs/events-api-v2-authentication/v1.3)). We use it as
  configured; no refresh.
- Every request carries `test_event_code`, as on Meta, so a demo never sends untagged events. **UNVERIFIED:** the
  parameter isn't on the two API pages we read; use a demo-only pixel.

### Only the website lead can be sent

The same [parameters](https://business-api.tiktok.com/portal/docs/parameters/v1.3):

- `ttclid` is **for web events only**.
- `crm` events require `lead.lead_id`, the ID of a **TikTok lead** (Lead Ads). Our leads come from a website form.
- `offline` events are conversions "in a physical store", standard events only, and take no `ttclid`.

So there is no documented way to send a CRM stage of a website lead with its click ID, and calling a salesperson's
stage a web event would be false. **Policy:** TikTok receives the website `lead` only (`event_source: web`, event
`Lead`, [supported events](https://business-api.tiktok.com/portal/docs/supported-events/v1.3)); every CRM stage is
withheld as `crm_stage_unsupported`. Revisit with a Lead Ads source (`lead_id`), or a documented change.

### What is sent

`event: "Lead"`, `event_time` (UTC seconds), `event_id` (the browser event ID), `user.ttclid`, SHA-256 `email` and
`phone`, `user.user_agent`, `page.url` (query removed, though TikTok recommends the full URL), and
`properties.value` with `currency`.

- Hashing: email trimmed and lowercased; phone in E.164 **with** `+`
  ([parameters](https://business-api.tiktok.com/portal/docs/parameters/v1.3)). No Gmail dot removal.
- No IP address (the pipeline stores none), no `ttp`, no names or address.

### Duplicates

TikTok deduplicates on `event_source_id`, `event` and `event_id`, keeping the first and discarding later ones
received **within 48 hours**
([deduplication](https://business-api.tiktok.com/portal/docs/event-deduplication/v1.3)). A retry sends the same
values. A send that got no answer is **not repeated after 48 hours** (it could count twice): the row stays
`unknown`, `unknown; retry withheld: dedup_window_passed`.

### Timing

No maximum event age was found on the pages read (**UNVERIFIED**). Ours: withhold `too_old` after **7 days**. A
`ttclid` is valid for the account's click-through window
([parameters](https://business-api.tiktok.com/portal/docs/parameters/v1.3)), which we can't see.

### Accepted and rejected

The answer is `code`, `message`, `request_id`; any code but 0 is an error
([report events](https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3)), and
20001 is partial success
([return codes](https://business-api.tiktok.com/portal/docs/return-codes-appendix/v1.3)). `accepted` (HTTP 2xx,
code 0) means taken, not matched. No answer, or one without a `code`, is `unknown`. **UNVERIFIED:** which codes
this endpoint returns.

| Codes                                    | Class                                  |
| ---------------------------------------- | -------------------------------------- |
| 40016, 40100, 40132, 40133               | `rate_limited`                         |
| 40102, 40104, 40105                      | `auth`                                 |
| 40001, 40007, 40118, 40125, 40300, 40301 | `config`                               |
| 40000, 40002, 40006                      | `bad_data`                             |
| 40050                                    | `duplicate`                            |
| 40202, 50000, 50002, 51305               | `transient` (5xx and 5xxxx: `unknown`) |
| 60001 maintenance                        | `retry_later`                          |
| anything else                            | `unclassified`                         |

### Corrections

The pages read describe **no way to delete, retract or restate a sent event** (**UNVERIFIED** that none exists;
resending an `event_id` is discarded within 48 hours, so it can't restate). Each sent event gets a
`not_correctable` item, as Meta's do.

## Rules for both (`routing-3`)

Everything in ADR 0005 applies, per destination: own click ID only (`msclkid` for Microsoft, `ttclid` for
TikTok), consent granted, one website lead per person per site (R10), the event time never rewritten.

|                        | Microsoft                                                                                                                                                   | TikTok                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Env vars unset         | withhold `destination_not_configured`                                                                                                                       | same                                                                  |
| Sensitive site         | click ID only, neutral names, table values; **off unless** `routing_config.sensitiveMicrosoftOffline = "click_id_only"` (`sensitive_microsoft_offline_off`) | nothing: the one event is a website event (`sensitive_website_event`) |
| CRM stage              | sent                                                                                                                                                        | withhold `crm_stage_unsupported`                                      |
| Global Privacy Control | withhold `gpc_opt_out`                                                                                                                                      | withhold `gpc_no_location`                                            |

- **Off unless set.** Google and Meta keep rows `pending` until credentials arrive. These two are optional
  extras with no account, so an unconfigured one records a policy outcome and schedules nothing. Events withheld
  this way are **not** sent when credentials are added later.
- **Consent.** The offline conversion object has no consent field. Microsoft requires notice and consent as the law
  requires ([help page](https://help.ads.microsoft.com/apex/index/3/en/56852)); TikTok requires "all necessary
  rights, permissions and lawful bases (including consent…)"
  ([data terms 2.5](https://ads.tiktok.com/i18n/official/policy/business-products-terms)). The rule is R3.
- **GPC.** We found no Microsoft field that carries an opt-out with an offline conversion (**UNVERIFIED**), so
  nothing is sent. TikTok's Limited Data Use needs an IP address and covers listed US states
  ([LDU](https://business-api.tiktok.com/portal/docs/limited-data-use/v1.3), an App Events SDK page that states
  the Events API requirement; the web payload has `limited_data_use`). We store no IP, so it is withheld; building
  the flag is left out until there is an address to send with it.
- **Sensitive, Microsoft.** Its UET safeguards page says advertisers subject to HIPAA must not use UET in ways that
  expose protected health information
  ([sensitive data](https://help.ads.microsoft.com/apex/index/3/en/60301)). That page is about the website tag;
  **UNVERIFIED** what Microsoft's policy says about a click-ID-only offline import for a health advertiser. So the
  switch defaults to off, including for the synthetic rehab site. A real health advertiser confirms it first.
- **Sensitive, TikTok.** Data terms 2.8 forbid sharing data that "includes health or financial information, or
  other categories of sensitive information" (same terms page), and the event needs the page URL. Nothing is sent.

## The send rule

As [ADR 0004's ingest rule](0004-google-data-manager.md#the-ingest-rule) does for Google, each client refuses,
before anything leaves, a click ID that isn't labelled synthetic: `msclkid` must start with `synthetic-msclkid-`
and `ttclid` with `synthetic-ttclid-`. Microsoft has no test mode, and TikTok's test code is unverified. There is
no setting that turns it off. The synthetic seed's older, unlabelled Microsoft click IDs are therefore refused
(`rejected: local_validation`) if the destination is ever configured.

## Consequences

- TikTok reports leads only, so it can't optimise toward sales stages from this pipeline.
- Both destinations count in the reconciliation, mostly as `no_own_click_id`.
- The rule above and the missing accounts mean nothing here can send a real person's click.
- The HubSpot property `click_ttclid` is new: run `pnpm hs:setup` on each account before web leads carry it.
- Before any live send: an account, a goal or pixel, one real request per platform to replace the UNVERIFIED
  points above.

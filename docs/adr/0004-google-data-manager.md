# 0004. Google conversions go through the Data Manager API

- **Status:** accepted. Decided from Google's documentation; **no request has been made yet** (the ad accounts
  don't exist: [Phase 8 evidence](../evidence/phase-8/README.md))
- **Date:** 2026-11-29. Google pages read the same day

## Context

The pipeline sends offline conversions (a lead's later sales outcomes) to Google Ads, for an account and a Cloud
project that have never uploaded a conversion.

## Decision

**`events:ingest` of the Data Manager API, and `requestStatus:retrieve` for the outcome.** The Google Ads API's
`UploadClickConversions` isn't used, built or kept as a fallback.

### Why not the Google Ads API

- Since 2026-06-15 the Google Ads API **takes no new adopters** of offline conversion imports, including enhanced
  conversions for leads. A caller that hadn't imported before gets
  `CUSTOMER_NOT_ALLOWLISTED_FOR_THIS_FEATURE`
  ([announcement](https://developers.google.com/ads/blog/posts/2026/05/changes-to-offline-click-conversion),
  [offline conversions guide](https://developers.google.com/google-ads/api/docs/conversions/upload-offline)).
- Google calls the Data Manager API the primary API for these imports (same announcement). It needs no developer
  token and no access-level approval, and takes `validateOnly`
  ([upgrade guide](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade),
  [field mappings](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade/field-mappings)).

### What the closed upload path means

| Consequence                   | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No second way in              | If the Data Manager API rejects our events, there is no API fallback for this project. The ledger records the rejection; nothing is retried elsewhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| One bad event fails the batch | Fast-fail: if any record fails request validation, nothing in the request is processed ([errors](https://developers.google.com/data-manager/api/devguides/concepts/understand-errors)). Validate locally, then `validateOnly`, then ingest, in small batches                                                                                                                                                                                                                                                                                                                                                                                                   |
| `200` is not success          | A successful ingest returns a `requestId` and means "accepted for processing". The result comes from `requestStatus:retrieve`: first after about 30 minutes, then with ×1.3 backoff up to 60 minutes apart, for up to 24 hours; status `PROCESSING`, `SUCCESS`, `PARTIAL_SUCCESS` or `FAILED` ([diagnostics](https://developers.google.com/data-manager/api/devguides/diagnostics)). Until then our state is `pending`                                                                                                                                                                                                                                         |
| `validateOnly` proves little  | It runs the same basic checks, ingests nothing, returns no `requestId` to poll, and doesn't predict processing errors (same pages)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Restate, never retract        | An event with an existing `transactionId` on the same action is an adjustment: value and currency are overwritten. An unknown `transactionId` **creates a new conversion** ([adjustments](https://developers.google.com/data-manager/api/devguides/events/google-ads/conversion-adjustments)). So restate only when the ledger shows the original as `SUCCESS`                                                                                                                                                                                                                                                                                                 |
| Retraction is manual          | The Data Manager API doesn't support retractions ([upgrade guide](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade)). Phase 12 prepares an adjustment file (`RETRACT`, order ID, adjustment time with a time zone) that a person uploads. Google asks for at least 24 hours after the conversion and processes adjustments for 54 days ([adjust conversions](https://support.google.com/google-ads/answer/7686280)). **UNVERIFIED:** that a new account can still upload an adjustment file; Google labels file import of conversions "legacy" ([file import](https://support.google.com/google-ads/answer/7014069)) |

### Request shape (built in Phase 10)

- `destinations[].operatingAccount`: the account that **owns** the conversion action (a parent or child account is
  refused: [upgrade guide](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade));
  `loginAccount`: the manager account; `productDestinationId`: an `UPLOAD_CLICKS` action
  ([send events](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events)).
- Per event: `eventTimestamp` (RFC 3339 with an offset, required), `eventSource` (required), `transactionId` =
  our `event_id`, one of `adIdentifiers.gclid` / `gbraid` / `wbraid`, `conversionValue` + `currency`, and
  `consent.adUserData` / `adPersonalization`
  ([events:ingest](https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest),
  [Consent](https://developers.google.com/data-manager/api/reference/rest/v1/Consent)).
- Limits: 2,000 events per request; 300 requests per minute and 100,000 per day per project
  ([limits](https://developers.google.com/data-manager/api/devguides/limits)).
- Auth: OAuth with the `https://www.googleapis.com/auth/datamanager` scope
  ([set up access](https://developers.google.com/data-manager/api/devguides/quickstart/set-up-access)). A consent
  screen left in "Testing" issues refresh tokens that expire after 7 days
  ([OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)).

## The ingest rule

Until this document is changed, every **real ingest** (`validateOnly: false`) must meet all of these:

1. **A dedicated, empty Ads account:** its own client account with no campaign, no billing and no other data
   source. Never an account that has served an ad.
2. **Labelled synthetic click IDs:** each event's `gclid` starts with `synthetic-gclid-`.
3. **No `userData`:** no hashed email, phone or address, and no IP address.
4. **Listed in `docs/evidence/`:** date, `requestId`, event count, `transactionId`s, the consent sent, and the
   status exactly as Google returned it, redacted. An ingest that isn't listed shouldn't have happened.

`validateOnly: true` requests may carry `userData` built from synthetic, reserved-domain identifiers, because
nothing is ingested. That is how the hashing is checked against Google (Spike D).

Phase 10 enforces rules 2 and 3 in the client, before any request is built: an event that breaks them is refused
locally, and there is no flag to turn the check off.

## Consequences

- We expect processing diagnostics, not successes, for synthetic click IDs, since they match no click. They are
  recorded verbatim. **UNVERIFIED:** which reason Google reports (the documented list includes
  `PROCESSING_ERROR_REASON_INVALID_GCLID`, `…_CLICK_NOT_FOUND` and `…_TOO_RECENT_CLICK`:
  [requestStatus](https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve)), and
  whether a made-up `gclid` passes the synchronous checks at all.
- Nothing can be shown in the Ads UI. Reports label Google's numbers as "the platform's processing status".
- Matching by user data (enhanced conversions for leads), which Google recommends to new importers
  ([offline imports](https://support.google.com/google-ads/answer/2998031)), is **not used**: rule 3. The hashing is
  built and tested (`@repo/identity`) and sent only with `validateOnly`.
- **UNVERIFIED:** whether a Google Ads test account can receive uploads (the plan assumes it can't, which is why
  the account is a real but empty one).

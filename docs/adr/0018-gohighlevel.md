# 0018. GoHighLevel as a third CRM source, through Marketplace app webhooks

- **Status:** accepted for building the adapter **offline**. No HighLevel account exists: nothing here has been
  run against HighLevel. Fixtures are built from its documentation
- **Date:** 2026-12-01. HighLevel pages read the same day
- **Mapping version:** `ghl-stage-1` (`@repo/crm-gohighlevel`). Routing stays `routing-3`; the reconciliation's
  counting rules become `recon-4`

## Context

Many local-services and healthcare marketers keep their sales pipeline in GoHighLevel (HighLevel). Its stage
changes have to end where HubSpot's and Salesforce's do: one `conversion_event` with the same event ID rule,
routing policy and delivery ledger ([ADR 0014](0014-salesforce-cdc.md), [ADR 0017](0017-hubspot-budget-and-one-read.md)).

## Platform facts this rests on

Links are to `marketplace.gohighlevel.com/docs`.

| Fact                                                                                                                                                                                                                                                                          | Source                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A webhook body is JSON with `type`, `locationId` and the record's fields. Contact events carry `id`, `email` and other contact fields. Opportunity events carry `id`, `contactId`, `pipelineId`, `pipelineStageId`, `status`, `monetaryValue`, `name` and `dateAdded`         | [ContactCreate](https://marketplace.gohighlevel.com/docs/webhook/ContactCreate), [ContactUpdate](https://marketplace.gohighlevel.com/docs/webhook/ContactUpdate), [OpportunityCreate](https://marketplace.gohighlevel.com/docs/webhook/OpportunityCreate) |
| `OpportunityStageUpdate` fires when the stage field is updated, `OpportunityStatusUpdate` when the status field is                                                                                                                                                            | [stage](https://marketplace.gohighlevel.com/docs/webhook/OpportunityStageUpdate), [status](https://marketplace.gohighlevel.com/docs/webhook/OpportunityStatusUpdate)                                                                                      |
| An opportunity's status is `open`, `won`, `lost` or `abandoned`                                                                                                                                                                                                               | [update status](https://marketplace.gohighlevel.com/docs/ghl/opportunities/update-opportunity-status)                                                                                                                                                     |
| A delivered body also holds `timestamp` and `webhookId` (and `appId`, `versionId` in one logged sample). The per-event schemas above don't list them                                                                                                                          | [webhook logs](https://marketplace.gohighlevel.com/docs/webhook/WebhookLogsDashboard), [guide](https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide)                                                                                  |
| `X-GHL-Signature` is an Ed25519 signature of the raw body, base64, checked with one public key HighLevel publishes. `X-WH-Signature` (RSA-SHA256) is legacy and was due to be removed on 1 September 2026                                                                     | [guide](https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide)                                                                                                                                                                         |
| Any answer outside `2xx`, or none, is retried up to 12 times with exponential backoff and jitter. A URL that fails more than 10% of over 10,000 deliveries in 3 days, twice, is paused. The guide says to store webhook IDs against duplicates                                | same guide                                                                                                                                                                                                                                                |
| OAuth is the authorization code grant; the code lasts 5 minutes; `state` is returned unchanged; PKCE isn't supported                                                                                                                                                          | [OAuth 2.0](https://marketplace.gohighlevel.com/docs/Authorization/OAuth2.0)                                                                                                                                                                              |
| Tokens come from `POST https://services.leadconnectorhq.com/oauth/token` (form-encoded, `user_type` `Company` or `Location`). An access token lasts about 24 hours. A refresh token lasts up to a year **or until used**: each refresh returns a new one and ends the old one | same page, [Get Access Token](https://marketplace.gohighlevel.com/docs/ghl/oauth/get-access-token)                                                                                                                                                        |
| A token is a sub-account's (`userType: Location`, with `locationId`) or an agency's (`Company`). A sub-account token can be derived from an agency's                                                                                                                          | [OAuth 2.0](https://marketplace.gohighlevel.com/docs/Authorization/OAuth2.0)                                                                                                                                                                              |
| `GET /contacts/{contactId}` (scope `contacts.readonly`) and `GET /opportunities/{id}` (`opportunities.readonly`) take a sub-account token and a `Version` header (`v3`)                                                                                                       | [get contact](https://marketplace.gohighlevel.com/docs/ghl/contacts/get-contact), [get opportunity](https://marketplace.gohighlevel.com/docs/ghl/opportunities/get-opportunity)                                                                           |
| Per app and per sub-account: 100 requests per 10 seconds and 200,000 per day. A `429` has **no `Retry-After`**; `X-RateLimit-Remaining`, `X-RateLimit-Interval-Milliseconds`, `X-RateLimit-Daily-Remaining` and `X-RateLimit-Daily-Reset` say how long to wait                | [rate limits](https://marketplace.gohighlevel.com/docs/other/rate-limits)                                                                                                                                                                                 |

## Decision

### 1. Marketplace app webhooks, five event types

| Event                            | Stored | Can mean a stage                     |
| -------------------------------- | ------ | ------------------------------------ |
| `OpportunityCreate`              | yes    | its `status` and `pipelineStageId`   |
| `OpportunityStageUpdate`         | yes    | its `pipelineStageId` only           |
| `OpportunityStatusUpdate`        | yes    | its `status` only                    |
| `ContactCreate`, `ContactUpdate` | yes    | never: they link a contact to a lead |
| anything else                    | no     | acknowledged with `200` and dropped  |

Each event is judged only on the field it says changed, so a stage move of an already won opportunity doesn't
count a second win. `OpportunityUpdate` doesn't say what changed and is dropped.

Polling the API was the alternative: it needs no public endpoint, but loses the stages between two polls and
spends the rate limit when nothing changed.

### 2. Verify, then parse

1. `X-GHL-Signature` over the raw bytes. No `X-GHL-Signature`: refused, even with a legacy header (it should
   no longer be sent).
2. Parse. A handled type without `locationId`, `webhookId`, `timestamp` or `id` is a `400`.
3. `timestamp` older than **24 hours** or more than 5 minutes ahead: refused (`401`). The limits are ours.
   HighLevel documents no replay window, and the signature covers no header, only the body.
4. `locationId` not in `GHL_LOCATION_IDS`: dropped. **One key signs every app's webhooks**, and the same key
   signs a [conversation provider's delivery URL](https://marketplace.gohighlevel.com/docs/webhook/ProviderOutboundMessage),
   so a valid signature proves "HighLevel sent this body to someone", not "to us". The location list and the
   strict event types are what narrow it. With `GHL_APP_ID` set, a body naming another `appId` is dropped too.

The public key is a setting (`GHL_WEBHOOK_PUBLIC_KEY`, copied from the guide), so tests use their own pair and a
key change needs no release. Without it and `GHL_LOCATION_IDS` the route answers `503`.

**UNVERIFIED:** that every delivery carries `timestamp` and `webhookId` (if not, they are refused, which is
visible in HighLevel's logs); whether a retry keeps both; how long the 12 retries span (one arriving after 24
hours is refused and lost to this pipeline).

The route is rate limited ([ADR 0012](0012-rate-limits.md)) on **refused** requests only: each is counted before
the check and given back when the signature holds, so a flood of forgeries is bounded and genuine deliveries
aren't dropped.

### 3. Store once, answer fast

One row per delivery in `gohighlevel_event`, keyed `ghl1:` + sha256 of `[locationId, webhookId]`
(`ON CONFLICT DO NOTHING`), in the same transaction as its job. Only IDs, the event type, pipeline, stage,
status, amount and time are kept: **no name, email or phone**. A contact event's address is used in that
transaction to link the contact and dropped. The route calls nothing outside the database.

**UNVERIFIED:** that `webhookId` is unique per event and the same on every retry.

### 4. Who recorded it

**HighLevel's documented webhooks name no author and no change source**: no user, no "API" or "workflow" flag.
(`assignedTo` is who the opportunity is assigned to.) So neither HubSpot's rule (`changeSource`) nor
Salesforce's (listed users) can be applied. What replaces them, failing closed:

- `GHL_SALES_PIPELINE_IDS`: pipelines whose stages and status **the owner declares only people change**. Counted
  as `person`.
- `GHL_SIM_PIPELINE_IDS`: pipelines a sales simulator works. Counted as `simulated_sales`.
- Any other pipeline converts nothing (`not_a_sales_pipeline`). With neither list set, nothing converts.

This is **weaker than the other two sources**: it is a statement about a pipeline, not evidence about one change.
A workflow or another integration that moves an opportunity in a listed pipeline would count as a person.

### 5. Our own writes

HighLevel doesn't document marking them (**UNVERIFIED** whether a delivery carries anything that would), and
this project writes nothing to HighLevel today. The rule for the day it does: register the write in
`gohighlevel_own_write` (location, opportunity, `stage` or `status`, value, time) **before** calling the API.
A change of that opportunity to that value, timed from 5 minutes before to 10 minutes after the write, is
`own_change`. A person setting the same value in that window is dropped too: it fails closed.

### 6. Stage mapping (`ghl-stage-1`)

| Change                                                        | Stage  | Action (`rehab`)            |
| ------------------------------------------------------------- | ------ | --------------------------- |
| stage becomes one in `GHL_MQL_STAGE_IDS` (none by default)    | mql    | `mql` (`qualified_call`)    |
| stage becomes one in `GHL_SQL_STAGE_IDS` (none by default)    | sql    | `sql_accepted` (`verified`) |
| stage becomes one in `GHL_SHOWED_STAGE_IDS` (none by default) | showed | `showed`                    |
| status becomes `won`, or stage one in `GHL_WON_STAGE_IDS`     | won    | `closed_won` (`admit`)      |

Tiers and repeatability come from `@repo/core`, shared with the other CRMs. A repeatable action's occurrence is
the opportunity ID. `lost` and `abandoned` convert nothing and correct nothing.

### 7. Reading back

A webhook that lacks a field is completed only where "the value now" is as good as "the value then":

| Missing                                   | Read        | Used                                                          |
| ----------------------------------------- | ----------- | ------------------------------------------------------------- |
| `contactId`                               | opportunity | yes                                                           |
| `monetaryValue` of a win                  | opportunity | yes; without an answer, no value                              |
| the contact's address (to link it)        | contact     | to match a lead, then dropped                                 |
| `pipelineId`, `pipelineStageId`, `status` | no          | `field_missing`: a read shows the value now, not what changed |

The contact's `attributionSource` holds click IDs. They aren't read: our leads' click IDs come from our own
form, session and HubSpot record.

### 8. Linking, event and job

- `gohighlevel_contact_link` maps `(locationId, contactId)` to one lead: by a reserved-domain address matching
  unpurged leads of at most one site (oldest submission), from a contact event or, failing that, a contact read.
  No lead is created and a link is never moved. A new link queues the contact's unrecorded changes again.
- `event_id` is `conversionEventId(lead, action, occurrence)`; `event_time` is the body's `timestamp`.
  **UNVERIFIED** that it is when the change happened rather than when it was sent.
- The job is a `gohighlevel_change` on `conversion-record`, keyed `ghl:<location>:<opportunity>`; it records,
  then fans out once (ADR 0017).

### 9. OAuth and rate limits

- A **sub-account** app and sub-account tokens only. An agency token is refused at install; deriving location
  tokens isn't built (the two documentation pages disagree on that endpoint's path).
- Refresh tokens are single-use, so a refresh holds a database lock on the location, reads the stored token,
  calls the token endpoint and stores the new token before using the access token. Encrypted with
  `TOKEN_ENCRYPTION_KEY`, in `gohighlevel_oauth_token` (HubSpot's table is keyed by a numeric portal ID).
  If the commit fails after HighLevel answered, the install is lost and has to be repeated.
- The read client keeps a per-location, per-process limit of 50 requests per 10 seconds (half the documented
  burst), and turns a `429`'s headers into the job's delay.

## Consequences

- Attribution of a change rests on the owner's declaration (decision 4). Read live deliveries before trusting it.
- A lead in two CRMs can be counted twice for repeatable actions, as in ADR 0014. One CRM per site should record
  sales stages; nothing enforces that.
- Changes processed out of order each keep their own time; two changes to one once-per-lead action keep the
  first one processed.
- A `ContactDelete` doesn't purge the lead. Privacy deletion stays HubSpot's webhook.
- A contact whose events all arrive before its lead exists links only on a later contact event or contact read.
- No install callback route ships: the first token is stored by a command ([setup](../gohighlevel.md)).

# Spike C and Phase 3, live: the dev app in real HubSpot (2026-11-28)

Real HubSpot, real webhooks. The developer account (248175893, the CLI shows it as `standard`) holds the project
`lead-lifecycle-pipeline-dev`. It was installed into the `demo` developer test account (248175909). The web app ran
locally (`next start` on :3100, local Postgres) behind a Cloudflare quick tunnel. Every contact was synthetic
(an `example.com` address). The tunnel and server were stopped afterwards, and the `targetUrl` edit was reverted.
Redacted: signatures (first 6 characters kept), emails (`<redacted>@domain`), client IPs and Cloudflare ray IDs.

## What ran

| Step                                                                                               | Result                                                                                                                                                 | File                                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `hs project validate`                                                                              | first **failed**: `Missing required field: 'config.permittedUrls'`. Added an empty `permittedUrls` (`fetch`, `img`, `iframe`) to both apps; then valid | `validate.json`                             |
| `hs project upload --force`                                                                        | build 1 `SUCCESS`, deployed; both sub-builds (`APPLICATION`, `WEBHOOKS`) succeeded, so the `triage_disposition` subscription was accepted              | `upload.json`, `list-builds.json`           |
| `pnpm hs:replay` (fixture, real client secret)                                                     | through the tunnel: `200`, stored 1, enqueued 1. Same event to localhost: `200`, a duplicate (stored 0)                                                | `replay-tunnel.txt`, `replay-local.txt`     |
| install from `/api/hubspot/oauth/start`                                                            | Zain chose `demo`, approved; one `oauth_token` row, `installed_via = app_start` (the callback carried our `state`), 7 scopes, refresh token encrypted  | (database)                                  |
| create a contact, set `lifecyclestage`, GDPR delete, all through the API with the demo service key | three deliveries, each answered `200`                                                                                                                  | `actions.txt`, `delivery-*.json`            |
| worker drain of the `triage` job                                                                   | real OAuth refresh, contact read, `hubspot_direct` Lead created                                                                                        | `../../phase-3/live/02-live-worker-run.txt` |
| privacy deletion                                                                                   | `contact.privacyDeletion` stored; the Lead's email, name, company and title were purged and `pii_purged_at` set                                        | (database)                                  |

## Answers to the open questions

1. **`triage_disposition` subscription:** accepted by the build (the property lives in the test accounts, not the
   developer account; the build didn't check).
2. **Field names:** events carry `subscriptionType` (not `eventType`), plus `appId`, `attemptNumber`, `changeFlag`,
   `changeSource`, `eventId`, `objectId`, `objectTypeId`, `occurredAt`, `portalId`, `sourceId`, `subscriptionId`.
3. **`object.creation`:** `objectTypeId` `0-1`. HubSpot also sent `contact.propertyChange` `lifecyclestage = lead`
   in the same batch: it sets a default stage on creation.
4. **`changeSource`:** `INTEGRATION` for every API write by the service key, with that key's `sourceId`. The GDPR
   delete made through the API arrived as **`CRM_UI`**, so `changeSource` isn't a reliable "who did it" for privacy
   deletions. A UI edit wasn't tested.
5. **Signatures:** v3 verified through the tunnel (`200`). Each delivery also carries `X-HubSpot-Signature` (v1/v2)
   and `X-HubSpot-Signature-Version: v1`, even though `X-HubSpot-Signature-v3` is present. Verify v3 and never route
   on the version header. `X-HubSpot-Timeout-Millis: 10000`.
6. **Delay** from `occurredAt` to our `receivedAt`: 1.5–1.8 s. All `attemptNumber` 0 (no retry was provoked).
7. **Refresh answer** (Phase 3.1): `200`, fields `access_token`, `expires_in` (1800), `hub_id`, `refresh_token`,
   `scopes`, `token_type`, `token_use`; the refresh token was **not** rotated.

## Not done here

- A retry (`attemptNumber` > 0) and a UI edit's `changeSource`.
- Replacing `source: docs` fixtures with recordings (`contacts-get.200.json`, the refresh answer): the contact read
  and the refresh body weren't recorded raw, only their outcome and field names.
- The `prod` app: upload and a test install from the production URL. It needs the prod app's client credentials and
  `PUBLIC_WEBHOOK_URL` on Vercel.
- The dev app's deployed build still targets this run's tunnel, which is gone. Until the next live session re-points
  it, deliveries for changes in `demo` fail; HubSpot retries them for a while and then drops them. Make no change in
  `demo` that the pipeline should see until then.

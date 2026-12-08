# Live checks on the deployed demo, 3–8 December 2026

Checks against the real services, run on the deployed sites (`lead-lifecycle-pipeline.vercel.app` and
`lead-lifecycle-pipeline-booking.vercel.app`) with synthetic data only. Account names, dataset and container IDs,
the session test code, hashed identifiers, cookies and tokens are redacted. Times are UTC.

| Check                                 | Result                                                | File                                   |
| ------------------------------------- | ----------------------------------------------------- | -------------------------------------- |
| A website `Lead` from our CAPI sender | accepted, HTTP 200, `events_received: 1`, no warning  | `meta-website-event-2026-12-04.json`   |
| An invalid `lead_id`                  | rejected, HTTP 400, subcode 2804036 "Invalid lead ID" | `meta-invalid-lead-id-2026-12-04.json` |
| Browser + server `Lead` pair          | the server copy shows **Deduplicated** in Test events | `meta-pair-*-2026-12-05.*`             |
| Tag Manager container                 | imported without changes and published                | below                                  |
| Booking on the second domain          | 8/8                                                   | `booking-handoff-2026-12-05.txt`       |
| Sentry for the worker                 | a dispatched sweep checked in `ok`                    | below                                  |
| The pipeline's own Meta send          | 3 `accepted` as test events, 1 withheld               | below                                  |
| Sentry from a browser (8 Dec)         | a test error was answered HTTP 200                    | below                                  |

## Meta: the browser + server pair (5 Dec)

`docs/evidence/phase-10/live/meta.ts pair` serves its Pixel page on `localhost`, and Events Manager's Test events
won't open a `localhost` URL (the button stays disabled), so the browser half came from the live demo site instead:

1. **Tag Manager.** The published container was empty. `integrations/gtm/container.json` was imported into it with
   the Pixel and GA4 IDs filled in: merge into the default workspace, 14 items added, 0 changed, 0 deleted, no
   import errors. It was published as a new version.
2. **The visit.** Test events opened `/sites/saas?fbclid=TEST-dedup-20261205e`. The visitor accepted all cookies
   and sent the form with synthetic details (`@example.com`, `+1 201-555-01xx`).
3. **What the page did.** `/api/lead` answered with event ID `0bba2508-29e3-42ca-81b0-60b6d649402a`. The page pushed
   `llp.lead_accepted` with that `event_id` and `meta_pixel_allowed: true`. The Tag Manager tag then sent the Pixel
   request `ev=Lead` with `eid=0bba2508-…` and an `fbc` built from the click ID (06:01:38).
4. **The routing decision** stored for the lead: Meta `send` (`routing-4`, consent granted); Google `withhold`,
   `no_own_click_id`.
5. **The server half.** A one-off script sent the same `Lead` with the same `event_id` through `buildMetaEvent` and
   `createMetaClient`, the calls `meta.ts` uses, with the session's test code (06:02:19). The request, redacted, and
   Meta's answer are in `meta-pair-server-half-2026-12-05.json`.
6. **Result.** `meta-pair-test-events-2026-12-05.png`: one `Lead`, the browser copy `Processed`, the server copy
   `Deduplicated`, both with the event ID `0bba2508-…`.

**Not shown here:** the pipeline's own server send for this lead. The lead's Meta job had **no delivery attempt**
11 minutes later (06:12), so step 5 was sent by hand.

**Cause and fix (5 Dec, re-read from the database on 8 Dec).** The GitHub `production` environment had no Meta secrets,
so the sweeper left Meta events waiting. After they were set, a dispatched sweep (run 47488347064, 06:20) sent three
Meta events, each `accepted`, mode `test_event`, HTTP 200: this lead's `0bba2508-…`, one other website `lead` and one
`mql` recorded on 3 Dec. It withheld one lead with no click ID (`not_sent_policy`, `no_click_id`). The database holds no
other Meta delivery attempt since 3 Dec. Test events was not re-read for the pipeline's own send.

**Found on the way:**

- A visit with no Meta click ID is withheld on both halves: a first lead without `fbclid` was stored with Meta
  `withhold`, `no_click_id`, so the page is told not to fire the Pixel either. This is by design.
- uBlock Origin Lite and a second blocker replaced the Tag Manager script with a stub, and removed `fbclid` from the
  address before the page read it. The first means no Pixel, which the server half is for. The second also hides
  the click ID from capture, so the server half is withheld too.
- In the first browser profile, the one with the blockers, Sentry's ingest answered 503 to the page's error reports.
  On 8 Dec a clean headless Chromium threw a test error on `/privacy`: the envelope POST was answered 200 with an event
  ID. The 503 was not reproduced; the app was not changed.

## Tag Manager

- Published contents: the 4 tags, 3 triggers and 7 variables of `container.json`, plus GTM's built-in variables.
- **Checked:** with consent given, the Pixel `Lead` fires on `llp.lead_accepted` with `eventID` = the lead's
  `event_id`.
- **Not checked:**
  - that the Pixel stays silent without consent (the tag requires `ad_storage` and `ad_user_data`);
  - the three GA4 tags (nothing was read in GA4).

## Booking on the second domain (5 Dec)

`booking-handoff.mjs` opens `/sites/saas?gclid=TEST-xdomain-…` headless, accepts, follows "Book a demo" and accepts
again on the booking domain. No form is sent. Run from the repo root with `node
docs/evidence/live-2026-12/booking-handoff.mjs`.

- **8/8 checks passed:** the click ID and the session ID travel in the link, the booking domain keeps the same
  session and fills the hidden `gclid` field, and Turnstile loads with no hostname error.
- The page's console also logged 8 errors, from both hosts, whose text is only styling placeholders
  (`%c%d font-size:0;color:transparent`). On 8 Dec a headless pass logged the same text from the Cloudflare Turnstile
  challenge frame (`challenges.cloudflare.com`), on pages with the widget. It is not this project's code.

## Sentry and the first live lead (3–4 Dec)

- **Sentry:** with the worker's DSN set as a GitHub secret, a dispatched sweep checked in `ok`.
- **Tag Manager:** loads on `/sites/saas`, and not on the sensitive site.
- **One live lead, read back from production:** a visit with `gclid=TEST-live-1`, then the form 56 s later. It
  produced a HubSpot contact, a consent record and a `lead` conversion event. Only counts and IDs were read.

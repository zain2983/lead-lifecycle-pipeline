# 0010. Browser capture and the lead form: what is stored when, and what can't be lost

- **Status:** accepted (Phase 9). Run locally against fakes and Cloudflare's dummy keys; not yet live
- **Date:** 2026-11-30

## Context

The click ID has to survive from the landing URL to the conversion event, without storing ad identifiers on a
device before the visitor agrees, and without losing a lead when a session, a CRM or an ad platform is unavailable.

## Decisions

1. **Memory first, storage with consent.** Click IDs and UTMs are read at once and held in memory, so a form on the
   same page or a later single-page route carries them. The attribution cookie and link decoration need
   `ad_storage`; the session cookie and `/api/collect` need `ad_storage` or `analytics_storage`. A visitor who loads
   another page before answering loses the click ID. That is intended.
2. **The server keeps ad identifiers only with `ad_storage`** (changed 2026-12-09; before, a submission kept its
   click ID whatever the answer, and routing withheld it). Click IDs, `fbc` and `fbp` are kept only with
   `ad_storage` granted and no Global Privacy Control signal (`adIdentifiersAllowed`); unanswered counts as refused.
   `/api/lead`, `/api/collect` and the Typeform webhook drop them from what they store, and the stored page and
   landing addresses lose their click parameters, whatever the page sent. Campaign tags (UTMs) stay: they name a
   campaign, not a person. The HubSpot upsert also writes none from the session after a refusal.
   - The browser is unchanged: it holds the values in memory, and its attribution cookie and link decoration follow
     `ad_storage` alone.
   - Rows written before the change keep their values until retention ([ADR 0015](0015-retention.md)).
3. **Unanswered is not denied.** Consent Mode tells tags "denied" by default; the stored record says `unspecified`
   until the visitor answers. GPC denies `ad_personalization` in both, and the server also reads `Sec-GPC`.
4. **The upsert job is committed with the lead.** It is inserted in the lead's transaction, 30 seconds delayed; a
   successful inline upsert (3 s) deletes it. A crash between the commit and the inline try therefore loses nothing.
5. **One lead per HubSpot contact.** `(portal, contact)` stays unique. The job that creates a contact stamps its ID
   on the web-form lead; an `object.creation` that arrives first stamps the oldest waiting web-form lead of the same
   email and target portal (`lead.hubspot_target_portal_id`, set at submit). A repeat submission keeps its own lead
   and website event but no contact ID, so **later CRM stages attach to the first lead**. A privacy deletion purges
   the repeats with it.
6. **The server decides whether a pixel may fire.** `/api/lead` answers `meta_pixel_allowed` from the same routing
   decision the server event gets (R5, R6).
7. **The public form accepts synthetic data only:** `example.com`/`.org`/`.net` addresses and `+1 NNN-555-01NN`
   phones. A sensitive site has no free-text fields and the server drops any that arrive.

## Consequences

- **A refused or unanswered lead usually shows as `no_click_id`, not `consent_denied` or `consent_unspecified`**,
  because routing looks for a click ID before consent (ADR 0005, "Order of evaluation"). The consent record still says
  what was answered. The reconciliation counts `no_click_id` as a loss rather than as policy, and its alert on that
  reason counts these leads too. The synthetic month writes its leads to the database directly, so its figures don't
  show this.
- **Ad blockers (seen live on 2026-12-05).** uBlock Origin Lite and a second blocker replaced the Tag Manager script with
  a stub and removed `fbclid` from the address before the page read it. Lost: the Pixel, and the Meta click ID, so the
  server event is withheld as well (`no_click_id`). Still working: the page, the consent banner, the form, and the
  stored lead, consent record and conversion event. Other blockers and other click IDs were not tested.

- Attribution of a returning contact's later sales stages follows the first lead's session; the CRM's click
  properties (overwritten by the latest submission) are read before the session (R1).
- A contact deleted in HubSpot between a timed-out inline upsert and the stamp could be created again by the retried
  job: the deletion event names a contact ID no lead holds yet. Not handled.
- `/api/collect` had no rate limit; Turnstile and the daily cap guarded `/api/lead` only. Phase 14 added limits to
  both ([ADR 0012](0012-rate-limits.md)).

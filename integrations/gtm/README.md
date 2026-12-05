# GTM web container (hand-written, imported once)

`container.json` was **written by hand** and did not come out of GTM. Its IDs are zeros and placeholders.

**Imported on 2026-12-05:** into the demo's real container, with the two constants filled in. It merged with no
errors and nothing to fix (14 items added, 0 changed, 0 deleted) and was published. On a live lead, the Pixel `Lead`
fired with `eventID` = the lead's `event_id`, and Meta deduplicated it against the server event
([evidence](../../docs/evidence/live-2026-12/README.md)). It has not been previewed in Tag Assistant, the GA4 tags
were not checked, and this file is not yet GTM's own export.

Google documents the
[`ContainerVersion` resource](https://developers.google.com/tag-platform/tag-manager/api/reference/rest/v2/accounts.containers.versions)
(read 2026-11-30). The file wrapper (`exportFormatVersion`, `exportTime`), the upper-case enum spelling, the tag type
codes and their parameter keys follow the shape of the UI's export files as the author knows it: **UNVERIFIED**.
Expect an import to need fixes.

## What it holds

| Tag                                       | Fires on                                           | Consent it needs             |
| ----------------------------------------- | -------------------------------------------------- | ---------------------------- |
| Meta Pixel `Lead`, `eventID` = `event_id` | `llp.lead_accepted` with `meta_pixel_allowed` true | `ad_storage`, `ad_user_data` |
| Google tag (GA4), automatic page view off | `llp.page_view`, not on the sensitive site         | `analytics_storage`          |
| GA4 `page_view`                           | the same                                           | `analytics_storage`          |
| GA4 `generate_lead`                       | `llp.lead_accepted`, not on the sensitive site     | `analytics_storage`          |

- The `dataLayer` it reads is documented in `packages/capture/src/data-layer.ts`.
- The Pixel fires only when the **server** says its routing would send the event to Meta (ADR 0005, R5), so the
  sensitive site never loads it (R6). Automatic event collection (`autoConfig`) is off.
- Keeping GA4 off the sensitive site is this container's choice; ADR 0005 doesn't cover analytics.

## Consent Mode defaults

The **page** sets them, not the container: `@repo/capture` pushes `gtag("consent","default", …)` (all four denied,
`wait_for_update: 500`) as its first `dataLayer` entry, and updates on the banner's answer. The GTM snippet must come
after `capture.start()`. A container-side default would need a consent template using GTM's consent APIs; a Custom
HTML tag is not a substitute, and none is included.

Server-side GTM isn't used: the app's server collector does that job.

## What the page side does

The demo pages load the snippet only when the server has `GTM_CONTAINER_ID` set (`.env.example`; unset in CI, tests
and e2e: no snippet, and the CSP names none of its hosts). Checked once against the published container (above).

- Only on the non-sensitive demo sites and their booking pages (`apps/web/lib/gtm.ts`). The sensitive site never
  loads it. Not on `/`, `/privacy`, `/status`, the scenarios, the console or the API.
- After `capture.start()`, so the Consent Mode defaults are the first `dataLayer` entry. No `<noscript>` iframe: it
  would load without consent.
- With the variable set, the CSP adds the Tag Manager, GA4 and Meta pixel hosts (`apps/web/lib/security-headers.ts`
  cites Google's and Meta's pages).
- `/privacy` describes it.

## To do (needs the accounts)

1. ~~Create a web container and import `container.json`~~ (done 2026-12-05, merged into the default workspace).
2. ~~Set the two constants~~ (done).
3. ~~Set `GTM_CONTAINER_ID` on Vercel~~ (done).
4. Debug in Tag Assistant: default before any tag, update on accept, Pixel only with `meta_pixel_allowed`, nothing
   from `/sites/rehab`. **Partly done** without Tag Assistant: the Pixel fired after accepting, with
   `meta_pixel_allowed` true and the server event's `eventID`, and the container doesn't load on `/sites/rehab`.
5. Export from GTM and replace `container.json`; remove the "hand-written" notes only then.

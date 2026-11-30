# GTM web container (hand-written, **untested in GTM**)

`container.json` was **written by hand**. No GTM account exists yet: it has never been imported, previewed in Tag
Assistant or published, and it did not come out of GTM. Its IDs are zeros and placeholders.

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

## The demo sites don't load GTM

No container ID exists, so no page includes the GTM snippet and nothing here runs in the demo.

## To do (needs the accounts)

1. Create a web container, import `container.json` into a new workspace (merge, rename conflicts).
2. Set the two constants (demo-only Meta dataset, GA4 property).
3. Add the snippet to the demo sites, after capture starts.
4. Debug in Tag Assistant: default before any tag, update on accept, Pixel only with `meta_pixel_allowed`, the same
   `eventID` as the server event, nothing from `/sites/rehab`. Take the screenshots.
5. Export from GTM and replace `container.json`; remove the "untested" notes only then.

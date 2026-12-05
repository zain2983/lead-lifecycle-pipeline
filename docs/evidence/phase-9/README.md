# Phase 9: browser capture, the demo sites and the lead form

- **Date:** 2026-11-30. **Branch:** `phase/9`. **Machine:** macOS, Node 26.5, Postgres 17 in `llp-postgres-1`,
  database `phase9` on `localhost:5433`, Chromium from Playwright 1.65.1. Sim stayed stopped.
- **Everything ran locally.** HubSpot was an **in-process fake**; no live HubSpot call was made. No request was
  made to a Meta or Google API, and the browser tests abort every request except to the app and Cloudflare.
- **Outside traffic:** Cloudflare Turnstile (script and `siteverify`, with Cloudflare's official **dummy keys**);
  public documentation pages (Turnstile testing and validation, the Tag Manager `ContainerVersion` reference); the
  npm registry; Playwright's browser download; GitHub's API for two actions' latest versions.
- **Result:** the code of PLAN 9.1, 9.3, 9.4 and 9.5 is built and passes locally. PLAN's "done when" is **not met**:
  the Playwright job has **not run in CI** (nothing was pushed), and the GTM debug screenshots need accounts.

## What is built

| PLAN      | What                                                                                                       | Where                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 9 (first) | The job that creates a web lead's contact stamps its ID; the triage upsert also matches by email           | `packages/crm-hubspot` (`web-lead.ts`, `leads.ts`), `apps/worker/src/hubspot-upsert.ts`, migration `20261130200000_web_form_target_portal` |
| 9.1       | Capture library, consent banner, `POST /api/collect`                                                       | `packages/capture`, `apps/web/lib/capture`                                                                                                 |
| 9.2       | A **hand-written** GTM container file, **untested in GTM**                                                 | `integrations/gtm`                                                                                                                         |
| 9.3       | `/sites/saas`, `/sites/rehab`, `/sites/<site>/book` on a second host name                                  | `apps/web/app/sites`                                                                                                                       |
| 9.4       | `POST /api/lead`, the website `lead` conversion event and its send jobs, inline upsert with queue fallback | `apps/web/lib/lead`, `packages/destinations/delivery/src/website.ts`                                                                       |
| 9.5       | Seven broken-install scenarios (`/scenarios`), and the checklist for three cases without tests             | `apps/web/e2e/broken-installs.spec.ts`, `docs/qa/install-checklist.md`                                                                     |
| CI        | An `e2e` job with browser caching                                                                          | `.github/workflows/ci.yml`                                                                                                                 |

Decisions: [ADR 0010](../../adr/0010-browser-capture-and-the-lead-form.md).

## Files here

| File                        | What it shows                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `01-playwright.txt`         | 15 browser tests against `next start` and the real database, real Turnstile dummy-key checks                                          |
| `02-tests-lead-collect.txt` | `/api/lead` and `/api/collect`: real Postgres and pg-boss, fake HubSpot, Turnstile stubbed                                            |
| `03-tests-web-lead.txt`     | Stamping, email match, one lead per contact, privacy purge                                                                            |
| `04-tests-capture.txt`      | The library's pure parts and the GTM file's internal consistency                                                                      |
| `05-tests-upsert-job.txt`   | The `hubspot-upsert` handler                                                                                                          |
| `06-recorded-run.json`      | The run the form shows past the daily cap: one real local submission (no CRM, nothing sent), made by `apps/web/scripts/record-run.ts` |

```sh
pnpm install && pnpm db:generate && pnpm db:deploy && pnpm --filter @repo/queue run migrate
pnpm --filter @repo/web exec playwright install chromium
pnpm lint && pnpm typecheck && pnpm test && pnpm e2e
```

To try the pages with `pnpm dev`, copy the Turnstile dummy keys from `.env.example` into `.env` and open
`http://localhost:3100/scenarios`.

## Broken installs: the loss, then the fix

Each row is one test; both halves are read from the database.

| Scenario                    | Broken: what the record shows                      | Fixed                                                                 |
| --------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- |
| Redirect drops the query    | no `gclid`; `no_click_id`                          | click kept; Meta `send`, Google `click_too_recent`                    |
| SPA starts tracking late    | `no_click_id`                                      | recovered from the navigation entry                                   |
| `fetch` drops hidden fields | no click, no session handle                        | whole payload sent                                                    |
| Second domain, plain link   | no click on the booking lead, new session          | click and session carried                                             |
| Banner not wired            | accepted, stored `unspecified`; withheld           | `granted`; a rejection still records lead and event, `consent_denied` |
| GPC ignored                 | `gpc: false`, personalisation granted, Meta `send` | `gpc: true`, Meta `gpc_no_location`                                   |
| Pixel blocked               | pixel-only install: no lead, no event              | `ConversionEvent` with the browser event ID                           |

`send` and `click_too_recent` are **routing decisions**, not deliveries. The "pixel" is a stand-in route on this app.
The GPC test sets only `navigator.globalPrivacyControl`; the `Sec-GPC` header path is tested in `lead.test.ts`.

## Not proven

- The CI job (written, never run; it was not rehearsed on an empty database either).
- Anything in GTM: import, tags, Consent Mode in Tag Assistant, the Pixel, GA4. No page loads GTM.
- A live HubSpot upsert from the form (optional in the brief; not attempted), so also the real answer to a partial
  batch upsert by email for a web lead, and the live order of `object.creation` against the stamp.
- Real Turnstile keys and a real widget's behaviour for people.
- A real second domain (cookies and decoration were tested between `localhost` and `127.0.0.1`), Safari and Firefox.
- The `hubspot-upsert` job drained by the sweeper or the worker end to end (handler and queueing are tested apart).

## Findings

1. A HubSpot contact can belong to one lead, so a repeat submission keeps its own lead without a contact ID, and
   later CRM stages attach to the first lead (ADR 0010, 5).
2. A purge by contact ID alone would miss such repeats; the purge now takes them too. A deletion that lands
   between a timed-out inline upsert and the stamp is still unhandled (ADR 0010, consequences).
3. A website `lead` with a fresh click is `click_too_recent` for Google, so its send job waits 6 hours.
4. `/api/collect` has no rate limit.
5. One browser test once took 47 s instead of about 4 s (cause not established; repeated runs, 4 × the then 14
   tests with no retries, passed).

## Live setup (status 2026-12-05)

Live results: [`../live-2026-12/`](../live-2026-12/README.md).

1. **GTM:** imported and published; the Pixel `Lead` checked live and deduplicated by Meta. Left: Tag Assistant,
   GA4, and replacing the file with GTM's own export
   ([steps](../../../integrations/gtm/README.md#to-do-needs-the-accounts)).
2. **Vercel:** done. The `booking` domain is its own project; the hand-off passed 8/8 live.
3. **Turnstile:** done. Real keys; the widget loads on both domains with no hostname error, and passed on the
   main form.
4. **HubSpot live check** (partly done: a live lead on 3 Dec made one contact; the lead record and the "no second
   lead after the webhook" check were not read): with the app installed in `demo` and `pnpm hs:setup --account demo` done, set
   `HUBSPOT_FORM_PORTAL_ID=248175909`, submit one synthetic lead, and confirm one contact, one lead with its ID, and
   no second lead after the webhook.

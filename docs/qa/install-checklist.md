# Install checklist: capturing the ad click

For the step-by-step runbook, see [verify an install](verify-install.md).

What to check on a site that runs `@repo/capture`. The first part is covered by browser tests
(`apps/web/e2e/broken-installs.spec.ts`: each shows the loss, then the fix). The second part has **no automated
test**: check it by hand.

## Covered by tests

| Check                                             | How it fails                                             | What to do                                                                             | Scenario page                |
| ------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------- |
| The ad URL keeps its query through every redirect | The landing page has no `gclid` or `fbclid`              | Forward the query string unchanged, including on `http` to `https` and `www` redirects | `/go/broken`, `/go/fixed`    |
| Tracking survives a single-page app               | The router rewrites the address before tracking reads it | Start capture first; it also reads the navigation entry                                | `/scenarios/late-tracking/*` |
| A custom submit sends every field                 | `fetch` is built from visible fields                     | Send `capture.leadPayload(form)`                                                       | `/scenarios/custom-fetch/*`  |
| A second domain gets the click                    | The link carries nothing                                 | List the domain in `linkedHosts`; keep a plain `<a href>`                              | `/scenarios/second-domain/*` |
| The banner updates consent                        | Accepting changes nothing                                | Call `capture.setConsent` on every answer and page load                                | `/scenarios/consent/*`       |
| GPC is honoured                                   | The signal is never read                                 | Leave GPC detection on; keep the server's `Sec-GPC` check                              | `/scenarios/gpc/*`           |
| The conversion doesn't depend on the pixel        | An ad blocker drops the request                          | Record it on the server with the browser event ID                                      | `/scenarios/pixel/*`         |
| An embedded Typeform gets the click (stand-in)    | The frame has none of the page's values                  | Mark the embed `data-llp-form` and declare the hidden fields ([setup](../typeform.md)) | `/scenarios/typeform/*`      |

## Not covered by tests

### Forms in an iframe

A form served from another origin inside an `<iframe>` can't be filled by the parent page's script, and the
iframe's own address has none of the landing page's parameters.

1. If you control the framed page, install capture inside it too, list its host in the parent's `linkedHosts`,
   and build the iframe's `src` with the click parameters (capture decorates links, **not** `iframe src`: the
   page must do this itself).
2. An embedded **Typeform** can be given the values: see [Typeform](../typeform.md). Only a local stand-in is tested;
   check a real form's hidden fields by hand (case, length, a first visit that answers the banner before the form).
3. If you don't control it (a third-party form), the only record left may be the CRM's own. For HubSpot forms,
   `hs_analytics_first_url` holds the first URL HubSpot's script saw, which may still carry the click ID. Use it
   **only in this case**, as a fallback after the form value, the CRM click properties and the session, and note
   that it is the first visit's URL, not necessarily this click's. Nothing in this repo reads it yet.
4. Check: submit through the iframe with `?gclid=test` on the parent, and read the lead's `submission` and the
   CRM contact.

Note that a third-party iframe also gets partitioned or blocked cookies in several browsers, so its session may
not be the parent's.

### A conversion tag that fires only on the thank-you page

A tag bound to a thank-you URL misses forms that show an inline message, double counts on reload and back
navigation, fires for anyone who opens the URL, and has no event ID to share with the server.

1. Trigger on the `llp.lead_accepted` `dataLayer` event instead (pushed once per event ID, after the server
   recorded the lead), and pass `event_id` as the Pixel's `eventID`.
2. Check: submit once, then reload and go back. The event must appear once.

### Long URLs clipped on the way

Email tools, link shorteners, proxies and older redirect scripts may cut a long URL. A cut click ID looks valid
and matches nothing.

1. Capture drops a parameter longer than 1,000 characters and a cleaned URL longer than 2,048 keeps only origin
   and path: it never stores part of a value. It **cannot** detect a value already cut upstream.
2. Check: click the real ad preview link (or the final link in the email), and compare the `gclid`/`fbclid` on
   the landing page with the one in the source link, character by character.
3. Check the server's and CDN's request-line limit (a long query can answer `414`).

### Also look at

- The click ID's case is unchanged at every hop (`fbclid` is case sensitive).
- A strict Content-Security-Policy allows the Turnstile script and frame (`challenges.cloudflare.com`).
- A visitor who answers the banner on a later page: without consent, a click ID lives only in memory, so a full
  page load before answering loses it. That is intended; decorate or answer first.

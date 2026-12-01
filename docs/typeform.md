# Typeform as a lead source

An embedded Typeform's submissions become the same leads, consent records and website `lead` conversions as the site's
own form. The decisions and their sources are in [ADR 0020](adr/0020-typeform.md).

**State: offline only.** No Typeform account exists and no real delivery has been received. Everything below is tested
with fixtures in the documented shape and a local stand-in for the embed script. Synthetic data only.

## Setup (for the owner)

Check your plan includes webhooks before starting; this project adds no paid service.

1. **Questions.** Add an email question (required), and any of first name, last name, phone, company and message.
   Optionally one yes/no or legal question about advertising use. It can only restrict consent: a "yes" grants
   nothing the cookie banner didn't.
2. **Hidden fields** ("URL parameters"; Workflow, then Pull data in). Declare every one of these:
   `gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `ttclid`, `fbc`, `fbp`, `utm_source`, `utm_medium`,
   `utm_campaign`, `utm_term`, `utm_content`, `session_id`, `landing_url`, `page_url`, `consent_ad_storage`,
   `consent_analytics_storage`, `consent_ad_user_data`, `consent_ad_personalization`, `consent_gpc`,
   `banner_version`, `event_id`.
3. **Settings** (web app):

   ```sh
   TYPEFORM_WEBHOOK_SECRET=<openssl rand -hex 32>
   TYPEFORM_FORMS={"<form-id>":{"site":"saas","fields":{"first_name":"<field-id>","consent":"<field-id>"}}}
   ```

   `site` is a demo site key. A role without an entry in `fields` is matched by the field ref `llp_<role>`; email and
   phone also by question type. Name the consent question here: if its ID is then missing from the form, consent is
   recorded as denied instead of being silently ignored. `HUBSPOT_FORM_PORTAL_ID` and `LEAD_DAILY_CAP` apply as for
   the site's own form.
4. **Database.** Apply the migration `20261206000000_typeform` before deploying the route.
5. **Webhook.** In the form's Connect panel (or the Webhooks API), add
   `https://<app>/api/webhooks/typeform` with the same secret, event `form_response` only, SSL verification on.
6. **Page.** Install capture as usual and mark the embed with `data-llp-form`:

   ```html
   <div data-tf-widget="<form-id>" data-llp-form="contact" data-tf-on-submit="onTypeform"></div>
   <script>
     // After capture.start():
     window.onTypeform = ({ formId }) => capture.embedSubmitted(formId);
   </script>
   <script src="//embed.typeform.com/next/embed.js"></script>
   ```

   - Load `embed.js` after `capture.start()`. An untouched inline widget is rebuilt when consent changes; for popup,
     slider, popover, side-tab and live embeds, load the script only after the banner is answered.
   - Don't use `data-tf-transitive-search-params` for click IDs: it passes them whatever the visitor answered.
   - A strict Content-Security-Policy needs `script-src https://embed.typeform.com`,
     `frame-src https://form.typeform.com` and the embed's stylesheet origin. This app's policy doesn't allow them: its
     pages use the stand-in.

## What the route answers

| Answer                              | When                                                                        | Typeform then        |
| ----------------------------------- | --------------------------------------------------------------------------- | -------------------- |
| `200 recorded` / `already_recorded` | stored now, or a redelivery of the same response token                      | done                 |
| `200 ignored`                       | another form, not `form_response`, no email, or data off the reserved lists | done                 |
| `400 unreadable`, `413`, `401`      | a signed body we can't read, too large, or a bad signature                  | a few retries        |
| `429 daily_cap` or `rate_limited`   | over the day's lead cap (nothing stored), or too many refused requests      | retries for 10 hours |
| `500 storage_failed`                | nothing was committed                                                       | a few retries        |
| `503 not_configured`                | no secret, no form map, or no database                                      | retries for 10 hours |

## What's unproven

Check these with the first real form, in this order:

1. Send a test submission; confirm the signature verifies and the payload parses.
2. Compare the stored `submission.gclid` and `fbclid` with the landing URL **character by character** (case and
   length). A long `landing_url` must arrive whole or not at all.
3. Confirm each hidden field arrives, and what happens to one you didn't declare.
4. Submit with a phone question and check the lead's phone.
5. Open the page fresh, answer the banner, then fill the form: the click ID must be there (the widget rebuild).
   Repeat in Safari and Firefox, and check a half-filled form survives a change of consent.
6. Redeliver one response from Typeform: `already_recorded`, one lead.
7. Check which field IDs or refs your form really sends.

# 0020. Typeform as a lead source: signed webhooks, hidden fields, and a consent question that only restricts

- **Status:** accepted. Offline only: no Typeform account, no delivery received. Built from the documentation and the
  embed library's source, read on 2026-12-01, and tested with fixtures and a local stand-in.
- **Date:** 2026-12-01

## Context

Many marketing sites collect leads with an embedded Typeform instead of a coded form. The submission happens inside
Typeform's frame, so the page's hidden inputs, Turnstile and `/api/lead` are all out of the picture. A Typeform
response has to become the same lead, consent snapshot, identifiers and website `lead` conversion.

## What Typeform documents

| Fact                                                                                                                                                                                                                                                                                | Source                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| With a webhook `secret`, `Typeform-Signature` is `sha256=` plus the base64 HMAC-SHA256 of the raw payload                                                                                                                                                                           | [Secure your webhooks](https://www.typeform.com/developers/webhooks/secure-your-webhooks/)                   |
| The secret and event types are set per webhook (`PUT /forms/{form_id}/webhooks/{tag}`)                                                                                                                                                                                              | [Create or update webhook](https://www.typeform.com/developers/webhooks/reference/create-or-update-webhook/) |
| `form_response` holds `form_id`, `token` (the response ID), `submitted_at` and `landed_at` (to the second), `hidden`, `definition.fields` and `answers`; a `legal` or `yes_no` answer is `boolean`; unanswered questions are absent; a `ref` nobody set can differ in every payload | [Example payload](https://www.typeform.com/developers/webhooks/example-payload/)                             |
| 30 s timeout. `404`/`410` disable the webhook at once; `408`, `423`, `429`, `503` are retried every 2–3 minutes for 10 hours; other failures a few times with back-off; a webhook that only fails is disabled (300 attempts in 24 h, or 100 in 5 minutes)                           | [Webhooks API](https://www.typeform.com/developers/webhooks/)                                                |
| The embed passes `hidden` in the frame URL's hash; in HTML it is `data-tf-hidden="name=value,…"`                                                                                                                                                                                    | [Embed configuration](https://www.typeform.com/developers/embed/configuration/)                              |
| Hidden fields (now "URL parameters") are declared on the form, lower case with underscores, and are visible in browser history and logs                                                                                                                                             | [Help centre](https://help.typeform.com/hc/en-us/articles/360052676612)                                      |
| The library reads the attributes once, when it builds an embed (`data-tf-loaded="true"` marks it); `\,` is a comma, unescaped once per pair; `window.tf.load()` builds embeds not yet built                                                                                         | [Typeform/embed source](https://github.com/Typeform/embed/tree/main/packages/embed/src)                      |

## Decisions

1. **Signature before anything.** `POST /api/webhooks/typeform` bounds the body at 256 kB, compares the signature over
   the raw bytes in constant time, then parses. Unset or short secret (under 24 characters) or no readable form map:
   `503`. Refused requests are rate limited and signed ones given back (ADR 0012, as for HighLevel). There is no
   timestamp in the signature, so a captured delivery replays for ever; decision 6 makes that a no-op. The route never
   answers `404` or `410`.
2. **The site comes from our settings.** `TYPEFORM_FORMS` maps each form ID to a demo site. A visitor can edit hidden
   fields, so none of them names the site. Another form's response is acknowledged and dropped.
3. **Questions are matched by `ref` or field ID**, by default the ref `llp_<role>` (`email`, `first_name`,
   `last_name`, `phone`, `company`, `message`, `consent`); without one, email and phone are found by answer type. Only
   the email is required. A value past `/api/lead`'s length limit is dropped, never cut.
4. **Capture fills the hidden fields.** An embed marked `data-llp-form` gets `/api/lead`'s hidden fields, with the
   same names, in `data-tf-hidden`; the owner's own pairs stay. Commas, backslashes and percent signs travel
   percent-encoded, because the library unescapes only one comma per pair; the server decodes them.
   - **Ad identifiers leave only with `ad_storage` and no GPC.** Typeform is another domain, and the values are in the frame's
     address from the moment it loads, before the visitor submits anything: the rule for decorated links applies
     (ADR 0010). Without it, click IDs, `fbc` and `fbp` are left out and page addresses lose their query. Campaign
     parameters and consent values always go.
   - **The webhook applies the server's rule again** (ADR 0010, decision 2): a refusal in the form's own question,
     a Global Privacy Control signal the page reported, or a refusal the session recorded since the page loaded drops
     the identifiers from the lead, the session and the stored response.
   - **The frame is built before the banner is answered.** When values change, an inline widget (`data-tf-widget`) the
     visitor hasn't touched is built again (`data-tf-loaded` removed, `window.tf.load()`). A touched one is left, so
     no answer is thrown away. Popup, slider, popover, side-tab and live embeds keep their first values: load their
     script after the banner is answered.
   - **Event ID.** Made when the embed is filled, sent as the hidden `event_id`. The page calls
     `capture.embedSubmitted(formId)` from the embed's `onSubmit`, which pushes `llp.lead_submit` with it.
5. **One core with `/api/lead`.** `apps/web/lib/lead/record.ts` writes the lead, consent record, identifiers, session
   gap-fill, website `lead` conversion and `hubspot-upsert` job for both. The lead is a `web_form` lead
   (`submission.form_provider = "typeform"`), so the daily cap, repeat rule, HubSpot stamping, privacy purge,
   diagnostics and reconciliation treat it like any other. The receiver is database-only: the upsert job isn't delayed
   and nothing is tried inline.
6. **Dedupe by response token.** `typeform_response (form_id, token)` is unique, written with the lead under a lock.
   A redelivery answers `already_recorded`. A missing, unreadable or already-used event ID is replaced by one derived
   from the response (`event_id_source: "server"`), which no pixel shares.
7. **Consent: the most restrictive answer wins.** The banner's state, from the hidden fields, is the base. An optional
   yes/no or legal question can only restrict it:

   | Banner (`ad_*`)         | Question                                                 | Stored `ad_storage`, `ad_user_data`, `ad_personalization` |
   | ----------------------- | -------------------------------------------------------- | --------------------------------------------------------- |
   | granted                 | yes, or not asked                                        | granted                                                   |
   | granted                 | no                                                       | denied                                                    |
   | denied                  | yes                                                      | denied                                                    |
   | unanswered or no fields | yes                                                      | unspecified: withheld                                     |
   | anything                | no                                                       | denied                                                    |
   | anything                | not yes or no, or the configured field isn't on the form | denied                                                    |

   A yes grants nothing, because this project can't know what the owner's question says. `analytics_storage` and GPC
   stay the banner's. The record is dated `landed_at`, when the hidden values were set, so a banner change made while
   the form was open is newer and wins; a refusal in the form is dated now.
8. **Time.** The lead and conversion carry Typeform's `submitted_at` (a retry can arrive hours later), never later
   than this server's clock.
9. **Daily cap: `429`, nothing stored.** Typeform retries for 10 hours, which may cross into the next UTC day.
   Otherwise the response exists only in Typeform.
10. **Synthetic data only.** An address anywhere in the answers or hidden fields off the reserved domains, or a phone
    answer that isn't a reserved fictional number, is acknowledged and dropped (`200`): a retry could never fix it.
11. **The stored response** is the payload as received, with the hidden page addresses cleaned. For a sensitive site
    only the answers that fill the lead and the consent answer, and our hidden fields, are kept: no free text, choices
    or definition. A privacy purge of the lead empties it (database trigger).

## What is withheld or lost

- No `llp.lead_accepted` and no `meta_pixel_allowed`: the server answers Typeform, not the page. A browser pixel that
  waits for them doesn't fire for Typeform leads; the server's conversion is the only one.
- No Turnstile (Typeform's own spam controls apply) and no visitor user agent from the webhook: it comes only from the
  session, where consent allowed one.
- No click ID for visitors without `ad_storage`, or whose consent came after they started a form.

## UNVERIFIED (no account; check on the first real form)

- That a real delivery matches the documented payload, and the signature our reading of it.
- The `phone_number` answer's shape: it isn't in the example payload's list.
- That hidden values keep their case (`fbclid` is case sensitive; a help-centre example shows `Fran` recorded as
  `fran`), and what length and number of hidden fields Typeform accepts (`landing_url` can be long).
- Whether an undeclared hidden field is ignored, and whether the form builder lets an owner set field refs.
- That rebuilding a widget with `window.tf.load()` works with the real script (read from its source, run only against
  the stand-in), and that focus moving into the cross-origin frame fires the parent's `blur` in each browser.
- That `landed_at` is the time the embed's frame was loaded.

## Consequences

- A banner grant made after a `no` in the form is newer and counts again (ADR 0005, R3: the latest answer).
- Two submissions of one person within the same second, or delivered out of order, are ordered by Typeform's
  to-the-second time; the repeat check at send time still allows one per destination (ADR 0005, R10).
- Free-text names or phone numbers can't be recognised by the reserved-data guard.
- The migration (`20261206000000_typeform`) must be applied before the route serves traffic.

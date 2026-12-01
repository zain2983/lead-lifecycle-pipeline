# 0011. Corrections: what is retracted or restated, and how

- **Status:** accepted for building Phase 12. Nothing has been sent or uploaded to a platform
- **Date:** 2026-11-30. Platform pages read the same day
- **Versions:** disposition map `disposition-1` (`@repo/core`), upload file `gads-adjustments-1`
  (`@repo/corrections`). A batch stores both

## Disposition map

| Disposition         | Action        | Counted as confirmed                                            |
| ------------------- | ------------- | --------------------------------------------------------------- |
| `spam`, `test`      | retract       | with evidence: a person, or an agent proposal a person approved |
| `partial_refund`    | restate total | a person, with evidence                                         |
| `duplicate`         | investigate   | n/a                                                             |
| `auto_disqualified` | hold          | n/a: a score isn't a retraction command                         |
| `no_show`           | keep          | n/a                                                             |
| anything else       | hold          | n/a                                                             |

A later CRM label that differs from the approved one withdraws the confirmation. A label with no approval carries
no evidence, so it holds.

## Paths

- **Google, restatement:** `events:ingest` with the original `transactionId`, event time, destination and
  identifiers and the new **total**, only while the ledger shows the original `accepted`: an unknown
  `transactionId` creates a new conversion
  ([adjustments](https://developers.google.com/data-manager/api/devguides/events/google-ads/conversion-adjustments)).
  The ledger masks account and action IDs, so each ingest now stores a hash of them; a restatement whose
  configured destination doesn't match it is held. Consent is read again at send time.
- **Google, retraction:** Data Manager has none, so a CSV a person uploads
  ([how to adjust conversions](https://support.google.com/google-ads/answer/7686280)), keyed by **order ID** (our
  event ID). Google recommends the order ID, it is the only key for `gbraid` clicks, and the file then holds no
  click ID or personal data.
- **Meta:** no retraction or restatement; every event that was or may have been sent gets a `not_correctable` item.
- **Microsoft and TikTok** (added 2026-12-01, [ADR 0015](0015-microsoft-ads-and-tiktok.md)): Microsoft takes
  both kinds through its API (path `microsoft_api`); TikTok events are `not_correctable`.

## Google's answer to an uploaded file (added 2026-12-01)

`pnpm ops corrections uploaded` takes the downloaded result file, or one row's outcome as a person read it, and
records it on each item (`gads-upload-results-1`).

- **Documented** (generically, for file imports): the download is a copy of the uploaded file with a `Results`
  column that confirms a row was imported or says why not
  ([import using files](https://support.google.com/google-ads/answer/7014069), read 2026-12-01), and adjustments
  are uploaded "the same way" ([adjustments](https://support.google.com/google-ads/answer/7686280)). The download
  links expire after 30 to 60 days.
- **UNVERIFIED:** that an adjustment's result file looks like this, its other columns, and the success wording.
- So **no wording is guessed**: the person passes `--success-text` as it appears in their file. Equal text is
  `applied`, other text `rejected`; no text, or no success text given, keeps the status. The words are stored
  (redacted). A row that isn't in the batch rejects the whole file.
- `applied` means Google's file said so. The adjustment page says some ignored adjustments report no error.
- An item that could never adjust anything (`cannot_adjust_original_not_recorded`,
  `quarantined_outside_window`) keeps its status; Google's words are stored beside it.

## Rules that are our choice

| Rule                                     | Why                                                                                                                                                                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A refused original still gets a file row | The ledger's verdict is Google's processing status, not the account's report. The item says `cannot_adjust_original_not_recorded`; uploading the row can adjust nothing                                               |
| A never-ingested original gets no row    | There is nothing to retract. Same status                                                                                                                                                                              |
| A retraction stops later sends           | Once a lead has a retraction item in a batch that isn't rejected, delivery withholds all its events (`lead_retracted`, `disposition-1`)                                                                               |
| 24 hours                                 | Counted from the later of the event and our first ingest: Google asks for 24 hours after the conversion                                                                                                               |
| 54 days                                  | Counted from the event time, the earlier of the possible starts. Checked at preparation, at upload and at restatement; late items are `quarantined_outside_window`. Applied to restatements too, which is our caution |
| Adjustment time                          | When it was confirmed (or, if that precedes the conversion, when prepared), always written with an offset. No date is changed                                                                                         |
| Sensitive sites                          | No restatement: they send only table values (ADR 0005, R6)                                                                                                                                                            |
| Approval                                 | Names a fingerprint of the items and the file shown; a changed batch isn't approved                                                                                                                                   |

## Limits

- Delivery's guard keys on correction items. A confirmed lead with no item yet (all its events still inside the 24
  hours and none at Meta, or no event at all) isn't blocked until `prepare` runs again.
- An uploaded row stays `submitted` until a person brings Google's answer back.
- A refund's total is compared with the originally recorded value, not with an earlier restatement.
- A new conversion upload and an adjustment can't share a file (Google's rule); this file holds retractions only.
- If a manager account tracks the account's conversions, Google wants adjustments uploaded there (same page).

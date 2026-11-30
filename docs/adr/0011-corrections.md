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
- What Google did with an uploaded row isn't recorded: the item ends `submitted`. Phase 13 shows it as a row.
- A refund's total is compared with the originally recorded value, not with an earlier restatement.
- A new conversion upload and an adjustment can't share a file (Google's rule); this file holds retractions only.
- If a manager account tracks the account's conversions, Google wants adjustments uploaded there (same page).

# Phase 12: corrections

- **Date:** 2026-11-30. **Branch:** `phase/11-12`. **Machine:** macOS, local Node, Postgres 17 in `llp-postgres-1`,
  database `phase11` on `localhost:5433`.
- **Nothing was sent or uploaded to Google or Meta.** Every platform answer below came from an in-process fake. The
  `FAILED` a synthetic click gets here is the fake's answer, not Google's. Outside traffic: public help and
  documentation pages.
- **Result:** the "done when" holds as a test: a confirmed-spam lead with a synthetic click ends as an approved,
  versioned retraction file and a `CorrectionItem` with status `cannot_adjust_original_not_recorded`
  (`packages/corrections/test/corrections.test.ts`, first test). Decisions:
  [ADR 0010](../../adr/0010-corrections.md).

| File                           | What it shows                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `01-tests-corrections.txt`     | The done-when; the 24-hour wait; 54-day quarantine; restatement only when accepted; unknown and resend; Meta |
| `02-tests-map-and-console.txt` | The disposition map; the console page and its decision route                                                 |

```sh
pnpm install && pnpm db:generate && pnpm db:deploy
pnpm --filter @repo/corrections exec vitest run --reporter=verbose
```

## The file

As the test checks it, byte for byte (the order ID is a hash of synthetic IDs and differs per run):

```csv
Order ID,Conversion Name,Adjustment Time,Adjustment Type,Adjusted Value,Adjusted Value Currency
<our event ID>,synthetic_mql,2026-11-30 12:30:00+0000,RETRACT,,
```

Its name: `google-retractions_disposition-1+gads-adjustments-1_<batch, 8 hex>_<content SHA-256, 12 hex>.csv`.

## The format, and what is confirmed

Read 2026-11-30: [How to adjust your conversions](https://support.google.com/google-ads/answer/7686280).

| Point                                                                                                        | Status                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Columns Order ID, Conversion Name, Adjustment Time, Adjustment Type, Adjusted Value, Adjusted Value Currency | named on the page as the columns to fill in                                                                                                                                                     |
| `RETRACT` / `RESTATE`; no value needed for a retraction                                                      | on the page                                                                                                                                                                                     |
| Order ID recommended; it must be the one recorded with the original                                          | on the page                                                                                                                                                                                     |
| `yyyy-MM-dd HH:mm:ss+z`, offset as `+0000`                                                                   | on the page                                                                                                                                                                                     |
| Adjustment time after the conversion and before the upload                                                   | on the page                                                                                                                                                                                     |
| Adjustments "within 54 days"; best at least 24 hours after the conversion                                    | on the page                                                                                                                                                                                     |
| No extra columns, no personal data                                                                           | on the page                                                                                                                                                                                     |
| **The header row's exact spelling and column order**                                                         | **UNVERIFIED**: the template downloads only inside an Ads account                                                                                                                               |
| **Whether the template wants a `Parameters:TimeZone=` line**                                                 | **UNVERIFIED**: none is written; each time carries its offset                                                                                                                                   |
| **That the `transactionId` sent through Data Manager matches "Order ID" here**                               | **UNVERIFIED** live: Google maps order ID to `transactionId` in its [field mappings](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/upgrade/field-mappings) |
| **That a new account can upload adjustment files at all**                                                    | **UNVERIFIED** (ADR 0004)                                                                                                                                                                       |

The page also points to preparing data in Google Ads Data Manager; its
[format page](https://support.google.com/google-ads-data-manager/answer/14184381) lists conversion imports and no
adjustment columns, so the Ads UI template is what this file follows.

## Using it

```sh
pnpm ops corrections prepare                     # approved spam proposals and CRM labels; sends nothing
pnpm ops corrections prepare --lead <id> --disposition partial_refund --event <id> --total 300 \
  --evidence "credit note 7" --confirmed-by <name>
# approve at /console/corrections, then:
pnpm ops corrections export --batch <id>         # a retraction file: upload it in Google Ads, then
pnpm ops corrections uploaded --batch <id>
pnpm ops corrections submit --batch <id>         # a restatement; later: check --batch <id>
```

## Not proven

- Anything Google does with a retraction row or a restatement.
- `check` and `submit` against a real account.

## Blocked on Zain

After Phase 10's accounts: in the Ads account, **Goals → Conversions → Uploads → plus → View templates**, download a
"Conversions adjustments" template and compare its header lines with the file above. If they differ, the writer in
`adjustment-file.ts` changes and the template version is bumped. Uploading a file is a person's step.

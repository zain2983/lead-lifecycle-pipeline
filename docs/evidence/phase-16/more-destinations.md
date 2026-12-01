# Microsoft Ads and TikTok as destinations: offline evidence

Decision and sources: [ADR 0015](../../adr/0015-microsoft-ads-and-tiktok.md). **No account exists on either
platform and no request has been sent to one.** Everything below comes from the code run against in-process
fakes and local Postgres. Nothing a fake answers is a platform response. All data is synthetic.

## How to reproduce

```sh
pnpm --filter @repo/dest-microsoft-ads --filter @repo/dest-tiktok-events test   # payloads, clients, classes
pnpm --filter @repo/delivery exec vitest run test/more-destinations.test.ts     # routing and the ledger
pnpm --filter @repo/corrections exec vitest run test/microsoft.test.ts          # corrections
TEST_REPORT_FILE=/tmp/month.md pnpm --filter @repo/worker exec vitest run test/month-destinations.test.ts
```

## Golden payloads

Printed by calling the payload builders (the same values the golden tests assert).

### Microsoft: a CRM stage

```json
{
  "ok": true,
  "request": {
    "OfflineConversions": [
      {
        "MicrosoftClickId": "synthetic-msclkid-AbC123",
        "ConversionName": "synthetic_sql_accepted",
        "ConversionTime": "2026-11-19T15:30:00.000Z",
        "ConversionValue": 520,
        "ConversionCurrencyCode": "USD"
      }
    ]
  }
}
```

### Microsoft: sensitive site (switched on)

```json
{
  "ok": true,
  "request": {
    "OfflineConversions": [
      {
        "MicrosoftClickId": "synthetic-msclkid-AbC123",
        "ConversionName": "synthetic_stage_5",
        "ConversionTime": "2026-11-19T15:30:00.000Z",
        "ConversionValue": 400,
        "ConversionCurrencyCode": "USD"
      }
    ]
  }
}
```

### Microsoft: retraction

```json
{
  "ok": true,
  "request": {
    "OfflineConversionAdjustments": [
      {
        "MicrosoftClickId": "synthetic-msclkid-AbC123",
        "ConversionName": "synthetic_sql_accepted",
        "ConversionTime": "2026-11-19T15:30:00.000Z",
        "AdjustmentTime": "2026-11-20T09:00:00.000Z",
        "AdjustmentType": "Retract"
      }
    ]
  }
}
```

### Microsoft: restatement

```json
{
  "ok": true,
  "request": {
    "OfflineConversionAdjustments": [
      {
        "MicrosoftClickId": "synthetic-msclkid-AbC123",
        "ConversionName": "synthetic_sql_accepted",
        "ConversionTime": "2026-11-19T15:30:00.000Z",
        "AdjustmentTime": "2026-11-20T09:00:00.000Z",
        "AdjustmentType": "Restate",
        "AdjustmentValue": 120.5,
        "AdjustmentCurrencyCode": "USD"
      }
    ]
  }
}
```

### TikTok: website lead (hashes are placeholders)

```json
{
  "ok": true,
  "event": {
    "event": "Lead",
    "event_time": 1795102200,
    "event_id": "0f0e0d0c-0b0a-4908-8706-050403020100",
    "user": {
      "ttclid": "synthetic-ttclid-AbC",
      "email": ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
      "phone": ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      "user_agent": "Mozilla/5.0 (synthetic visitor)"
    },
    "page": {
      "url": "https://saas.example.com/demo"
    },
    "properties": {
      "value": 104,
      "currency": "USD"
    }
  }
}
```

### TikTok: sensitive site

```json
{
  "ok": false,
  "problems": ["a sensitive site sends TikTok nothing"]
}
```

### TikTok: CRM stage

```json
{
  "ok": false,
  "problems": ["only the website lead can be sent to TikTok"]
}
```

The TikTok client wraps an event as
`{"event_source": "web", "event_source_id": <pixel>, "test_event_code": <code>, "data": [event]}`.

## A seeded month with all four configured

30 simulated days, seed 42, platform trouble injected, one delivery job made to fail every retry. **Unexplained
gap: 0.** Counts are of simulated traffic; they say nothing about any platform.

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 167   | 106    | 61       | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 130   | 119    | 11       | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 119   | 74     | 25       | 20              | 0           |
| stage_events      | all         | CRM change: recorded as a conversion?                                      | 139   | 103    | 36       | 0               | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 233   | 58     | 174      | 1               | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 233   | 31     | 201      | 1               | 0           |
| conversion_events | microsoft   | conversion × destination: released for sending?                            | 233   | 41     | 191      | 1               | 0           |
| conversion_events | tiktok      | conversion × destination: released for sending?                            | 233   | 13     | 219      | 1               | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 58    | 58     | 0        | 0               | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 31    | 26     | 0        | 5               | 0           |
| sent              | microsoft   | conversion × destination: the platform took the request?                   | 41    | 39     | 0        | 2               | 0           |
| sent              | tiktok      | conversion × destination: the platform took the request?                   | 13    | 13     | 0        | 0               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 58    | 53     | 0        | 5               | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 26    | 26     | 0        | 0               | 0           |
| platform_status   | microsoft   | conversion × destination: the platform's own status says it was processed? | 39    | 39     | 0        | 0               | 0           |
| platform_status   | tiktok      | conversion × destination: the platform's own status says it was processed? | 13    | 13     | 0        | 0               | 0           |

## What is unproven

- Neither API has answered a request from this code: bodies, headers, HTTP statuses and error shapes rest on the
  pages cited in the ADR, and the fakes repeat our reading of them.
- Microsoft: the REST fault's status and body; how long a refresh token lasts; the click wait (the help page says
  both one hour and five); a repeated adjustment's answer; whether an accepted conversion is ever attributed (the
  API doesn't say, and the offline conversion error reporting isn't read); policy for a health advertiser.
- TikTok: `test_event_code` (not on the API pages read); which return codes the events endpoint uses; any maximum
  event age (7 days is ours); that no correction method exists anywhere; whether a lead sent without an IP address
  matches.
- No live account setup: goal names and the two-hour goal wait, the pixel, token generation.
- The browser capture of `msclkid` and `ttclid` is unit-tested; it wasn't driven in a real browser (no
  Playwright run), and `click_ttclid` was not created in a live HubSpot account.

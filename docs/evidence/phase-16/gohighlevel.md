# Phase 16: GoHighLevel as a CRM source, offline

**Nothing here touched HighLevel.** No account exists. Webhook bodies are fixtures written from HighLevel's
documentation and signed with **key pairs made by the tests**; the record reads, the token endpoint, HubSpot,
Meta and Google are in-process fakes. Postgres (17, local Docker) and pg-boss are real. The `accepted`,
`SUCCESS` and similar answers below come from the fakes, not from any platform. Setup and what is unproven:
[docs/gohighlevel.md](../../gohighlevel.md).

Produced 2026-12-01 on macOS, Node 26.5.0 (the repo asks for ≥ 22.12; CI uses 24, not run here), from the
worktree of branch `feat/gohighlevel`:

```
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter @repo/crm-gohighlevel exec vitest run --reporter=verbose
pnpm --filter @repo/web exec vitest run test/gohighlevel --reporter=verbose
TEST_REPORT_FILE=<file> TEST_TRACE_FILE=<file> pnpm --filter @repo/worker exec vitest run \
  test/gohighlevel.test.ts test/month-gohighlevel.test.ts --reporter=verbose
```

## What the brief asked to see

| Case                                                                  | Result in the tests                                                                                                                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A valid signature                                                     | stored once, one job                                                                                                                                               |
| A wrong key's, a changed body's, a missing or a legacy-only signature | `401`, nothing stored                                                                                                                                              |
| A signed body older than 24 hours, or 10 minutes ahead                | `401`, nothing stored                                                                                                                                              |
| The same delivery again                                               | `stored: false`, no second job; a second webhook saying the same makes no second conversion or send                                                                |
| Stage updates out of order                                            | each conversion keeps its own `timestamp`. Two changes to one once-per-lead action in reverse keep the first processed (ADR 0018); no GoHighLevel test covers that |
| A registered write of ours coming back                                | `own_change`, no conversion                                                                                                                                        |
| A stage change                                                        | one conversion; one ledger row per destination; one send to each configured fake                                                                                   |
| Microsoft and TikTok unconfigured                                     | withheld as `destination_not_configured`, no job                                                                                                                   |
| A pipeline nobody declared                                            | `not_a_sales_pipeline`                                                                                                                                             |

## Route (`apps/web`)

```
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > is closed until the key and a location are set
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > stores a signed delivery once and queues one job
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > refuses a bad, missing or legacy-only signature before reading the body
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > refuses a stale signed body, and one from the future
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > drops another location's and another app's events, and types it doesn't read
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > answers 400 for a handled type it can't read, and 413 for a body past the cap
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > logs no name, address or phone
 ✓ test/gohighlevel-webhook.test.ts > POST /api/webhooks/gohighlevel > limits refused deliveries per address, and never counts signed ones
 Test Files  1 passed (1)
      Tests  8 passed (8)
```

## Worker: intake to ledger, and the seeded month

```
 ✓ test/gohighlevel.test.ts > an opportunity's change > records one conversion and sends it once to each configured destination
 ✓ test/gohighlevel.test.ts > an opportunity's change > does nothing new for a duplicate delivery, a repeated stage or a replayed job
 ✓ test/gohighlevel.test.ts > an opportunity's change > takes each change's own time, whatever order they arrive in
 ✓ test/gohighlevel.test.ts > an opportunity's change > ignores our own write coming back
 ✓ test/gohighlevel.test.ts > an opportunity's change > converts nothing in a pipeline nobody declared
 ✓ test/gohighlevel.test.ts > an opportunity's change > is sent under neutral names with a fixed value on a sensitive site
 ✓ test/gohighlevel.test.ts > an opportunity's change > records nothing for a deleted person
 ✓ test/gohighlevel.test.ts > linking and reading back > waits for a link, and records the change when a contact event makes it
 ✓ test/gohighlevel.test.ts > linking and reading back > reads the contact to link it, and queues the changes that were waiting
 ✓ test/gohighlevel.test.ts > linking and reading back > makes no link when the waiting changes can't be queued, so the retry does both
 ✓ test/gohighlevel.test.ts > linking and reading back > reads the opportunity for a missing contact and amount
 ✓ test/gohighlevel.test.ts > linking and reading back > records no value rather than inventing one
 ✓ test/gohighlevel.test.ts > linking and reading back > never takes a missing stage from a read
 ✓ test/gohighlevel.test.ts > linking and reading back > retries a failed read after HighLevel's wait, and holds what a person must fix
 ✓ test/gohighlevel.test.ts > linking and reading back > holds the job when GoHighLevel isn't configured, and skips another location's
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > has no unexplained gap
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > counts every HighLevel change beside HubSpot's
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > made conversions, once each, and says why the rest made none
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > has no unexplained gap for any single click date either
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > traces HighLevel records through the seven checks
 ✓ test/month-gohighlevel.test.ts > a seeded month with GoHighLevel changes > reports a HighLevel change whose job vanished
 Test Files  2 passed (2)
      Tests  21 passed (21)
```

## Package (`@repo/crm-gohighlevel`)

```
 ✓ test/mapping.test.ts > ghl-stage-1 > maps each listed stage to the shared action and tier
 ✓ test/mapping.test.ts > ghl-stage-1 > takes status won on a status update or a creation
 ✓ test/mapping.test.ts > ghl-stage-1 > judges only the field the event says changed
 ✓ test/mapping.test.ts > ghl-stage-1 > ignores our own write, whoever's pipeline it is
 ✓ test/mapping.test.ts > ghl-stage-1 > converts nothing outside the declared pipelines
 ✓ test/mapping.test.ts > ghl-stage-1 > says when the changed field wasn't sent
 ✓ test/mapping.test.ts > ghl-stage-1 > refuses ambiguous settings
 ✓ test/events.test.ts > webhook bodies > reads an opportunity event and keeps no name
 ✓ test/events.test.ts > webhook bodies > reads a contact event: its ID and address, nothing else about the person
 ✓ test/events.test.ts > webhook bodies > treats a missing, null or empty optional field as not sent
 ✓ test/events.test.ts > webhook bodies > drops the types it doesn't read
 ✓ test/events.test.ts > webhook bodies > says which fields are wrong without quoting them
 ✓ test/events.test.ts > webhook bodies > dedupes on the location and webhook ID alone
 ✓ test/reader.test.ts > record reads > reads a contact's address with the location's token and the API version
 ✓ test/reader.test.ts > record reads > reads an opportunity's contact and amount
 ✓ test/reader.test.ts > record reads > answers null for a record that isn't there
 ✓ test/reader.test.ts > record reads > refuses another location's record and an ID that isn't one
 ✓ test/reader.test.ts > record reads > refreshes a refused token once
 ✓ test/reader.test.ts > record reads > takes the wait from a 429's own headers
 ✓ test/reader.test.ts > record reads > keeps each location inside its budget
 ✓ test/reader.test.ts > record reads > classifies the other failures, quoting nothing
 ✓ test/oauth.test.ts > OAuth > stores the refresh token encrypted at install
 ✓ test/oauth.test.ts > OAuth > refuses an agency token and a location that isn't listed
 ✓ test/oauth.test.ts > OAuth > refreshes once for concurrent callers, stores the new token, and caches until near expiry
 ✓ test/oauth.test.ts > OAuth > lets a second process spend the successor, never the same token twice
 ✓ test/oauth.test.ts > OAuth > records a refusal and a silence without any token, and keeps the stored one
 ✓ test/oauth.test.ts > OAuth > says when there is no install
 ✓ test/signature.test.ts > X-GHL-Signature > accepts the signature of the exact bytes
 ✓ test/signature.test.ts > X-GHL-Signature > refuses a changed body, another key's signature, a missing and a malformed one
 ✓ test/signature.test.ts > X-GHL-Signature > reads a one-line PEM with literal newlines
 ✓ test/signature.test.ts > X-GHL-Signature > refuses a key that isn't an Ed25519 public key
 ✓ test/signature.test.ts > freshness > takes a body inside the window and refuses one outside it
 ✓ test/store.test.ts > stored events and links > stores one delivery once
 ✓ test/store.test.ts > stored events and links > links a contact to the oldest lead with its address, and its waiting changes with it
 ✓ test/store.test.ts > stored events and links > stores no address, and links none outside the reserved domains
 ✓ test/store.test.ts > stored events and links > recognises a registered write coming back, for that field, value and time only
 ✓ test/store.test.ts > stored events and links > serialises token refreshes and drops a replacement when the work fails
 Test Files  6 passed (6)
      Tests  37 passed (37)
```

## The seeded month

30 days of simulated traffic (seed 18) with 344 GoHighLevel deliveries beside HubSpot's changes, 17 of them
sent twice. Reconciliation under `recon-4` and `routing-3`: **unexplained gap 0**, over the month and for each
click date alone. Hop table, verbatim:

| Hop               | Destination | Counted                                                                    | Total | Passed | Excluded | Lost or pending | Unexplained |
| ----------------- | ----------- | -------------------------------------------------------------------------- | ----- | ------ | -------- | --------------- | ----------- |
| sessions          | all         | visit: sent the form?                                                      | 166   | 99     | 67       | 0               | 0           |
| leads             | all         | lead: has a HubSpot contact?                                               | 141   | 131    | 10       | 0               | 0           |
| hubspot_contacts  | all         | lead with a contact: has a sales stage change?                             | 131   | 115    | 7        | 9               | 0           |
| stage_events      | all         | CRM change: recorded as a conversion?                                      | 390   | 263    | 110      | 17              | 0           |
| conversion_events | google      | conversion × destination: released for sending?                            | 404   | 122    | 282      | 0               | 0           |
| conversion_events | meta        | conversion × destination: released for sending?                            | 404   | 93     | 311      | 0               | 0           |
| conversion_events | microsoft   | conversion × destination: released for sending?                            | 404   | 0      | 404      | 0               | 0           |
| conversion_events | tiktok      | conversion × destination: released for sending?                            | 404   | 0      | 404      | 0               | 0           |
| sent              | google      | conversion × destination: the platform took the request?                   | 122   | 122    | 0        | 0               | 0           |
| sent              | meta        | conversion × destination: the platform took the request?                   | 93    | 87     | 0        | 6               | 0           |
| platform_status   | google      | conversion × destination: the platform's own status says it was processed? | 122   | 114    | 0        | 8               | 0           |
| platform_status   | meta        | conversion × destination: the platform's own status says it was processed? | 87    | 87     | 0        | 0               | 0           |

The `stage_events` reasons that GoHighLevel changes added (verbatim rows):

```
| stage_events | all | 23 | no_rule_for_change | ghl-stage-1 | This CRM change isn't a conversion in the signal design. |
| stage_events | all | 17 | not_a_sales_pipeline | ghl-stage-1 | The GoHighLevel pipeline isn't one declared as changed only by sales people (or the simulator). |
| stage_events | all | 17 | own_change | ghl-stage-1 | This project's own write to the CRM: it never counts. |
| stage_events | all | 17 | gohighlevel_field_missing | The GoHighLevel webhook didn't say what changed, or whose opportunity it was. | Compare the opportunity in GoHighLevel with what was recorded. |
```

`ops trace` walks them; one record from the run, verbatim:

1. `ghl:812` (google, click date 2026-11-28): **Stage met the filter**: stage_events: excluded_by_policy not_a_sales_pipeline. Reconciliation: stage_events: excluded_by_policy not_a_sales_pipeline.

## The install command

Run once against a local fake token endpoint (a throwaway script; random key and location):

```
fake token endpoint got: POST client_id,client_secret,user_type,grant_type,code,redirect_uri authorization_code Location
{"msg":"gohighlevel installed","locationId":"smokee121d0c53f56","scopes":["contacts.readonly","opportunities.readonly"]}
```

## Not shown here

Anything from a live account: see [what remains unproven](../../gohighlevel.md#what-remains-unproven).

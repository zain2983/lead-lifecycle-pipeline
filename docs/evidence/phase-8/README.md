# Phase 8: model, identity and the platform decisions (offline half)

- **Date:** 2026-11-29. **Branch:** `phase/8`. **Machine:** macOS, Node 26.5.0 locally (CI uses 24), pnpm 11.21.0,
  Postgres 17 in `llp-postgres-1`, database `phase8` on `localhost:5433`.
- **No request was made to any ad platform.** The Google Ads, Data Manager and Meta accounts don't exist yet. The
  only outside traffic was reading public documentation pages. Nothing ran against Supabase, HubSpot, Vercel, GitHub
  Actions or Sim.
- **Result:** the data model, event identity, identifier hashing and decisions are done and tested locally.
  **Spike D (PLAN 8.5) is not done**: it is [Blocked on Zain](#blocked-on-zain).

## What is built and tested

| PLAN | What                                                                                                                                                                                                                                                                          | Where                                                      |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 8.1  | `AttributionSession`, `ConsentRecord`, `Identifier`, `ConversionEvent`, `DeliveryAttempt`, `DeliveryStatus`, `CorrectionBatch`/`Item`, `ReconciliationRun`/`Row`; `lead.synthetic_key` unique per portal. One migration with hand-written RLS, CHECK constraints and triggers | `packages/db/prisma/migrations/20261128204000_data_model/` |
| 8.2  | Signal design, including how the sales simulator's writes count as a person                                                                                                                                                                                                   | [`docs/signal-design.md`](../../signal-design.md)          |
| 8.3  | `conversionEventId`                                                                                                                                                                                                                                                           | `packages/core/src/events.ts`                              |
| 8.4  | Normalise per destination, hash once; golden tests from the platforms' published examples                                                                                                                                                                                     | `packages/identity/`                                       |
| 8.6  | [ADR 0004](../../adr/0004-google-data-manager.md) (with the ingest rule), [ADR 0005](../../adr/0005-routing-policy.md)                                                                                                                                                        | `docs/adr/`                                                |

**Not built** (later phases): capture, routing code, any ad-platform client, correction files, reconciliation. The
new tables have no writer yet, except that a privacy deletion now removes a lead's identifiers. The sales-simulator
rule is written down; `conversion-mapping.ts` still holds the earlier draft.

## Files

| File                          | What it is                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `01-migration.txt`            | `migrate deploy` with nothing pending, an empty schema diff after the migration, row-level security on all 21 tables, and the new triggers |
| `02-tests-identity.txt`       | `@repo/identity`, verbose: golden and rule tests                                                                                           |
| `03-tests-event-identity.txt` | `conversionEventId`, verbose                                                                                                               |
| `04-tests-db.txt`             | The new constraints and triggers, RLS and the ERD, verbose, on real Postgres                                                               |
| `spike-d/build-requests.ts`   | Writes the three request templates. It sends nothing                                                                                       |
| `spike-d/*.json`              | **Templates, never sent.** Placeholders in angle brackets                                                                                  |

```sh
pnpm install && pnpm db:generate && pnpm db:deploy
pnpm --filter @repo/db migrate:deploy
pnpm --filter @repo/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
pnpm --filter @repo/identity exec vitest run --reporter=verbose
pnpm --filter @repo/core exec vitest run events --reporter=verbose
pnpm --filter @repo/db exec vitest run data-model-constraints rls erd --reporter=verbose
pnpm exec tsx docs/evidence/phase-8/spike-d/build-requests.ts
```

Local paths are shortened to `<repo>`.

## Blocked on Zain

### A. Create the accounts (free; no billing, no payment method)

Google:

1. A new Cloud project that has never had a developer token. Enable the **Data Manager API**.
2. OAuth consent screen (External). Publish it, or accept that a refresh token from a "Testing" app expires after
   7 days. Add yourself as a test user if it stays in Testing.
3. An OAuth client of type **Desktop app**, with the scope `https://www.googleapis.com/auth/datamanager`. Keep its
   JSON file outside the repo.
4. A Google Ads **manager** account, and under it a **dedicated, empty client** account: no campaign, no billing,
   currency **USD**.
5. In the client account: Goals → Conversions → New → Import → CRM or other data sources → clicks (`UPLOAD_CLICKS`),
   named `synthetic_sql_accepted`, click-through window 90 days. Note the creation time: **wait 6 hours** before the
   ingest. Set it **secondary**. (Spike D needs only this one; the other names are in the signal design.)
6. Accept the customer-data terms in the client account.

Meta:

7. A business portfolio.
8. Events Manager → a new **demo-only** dataset. Never a real pixel: test events are not dropped, Meta uses them.
9. Generate a Conversions API token; copy the Test Events code. No ad account.

Put the values in the repo's `.env` (gitignored), never in a command line or a file in git:
`META_DATASET_ID`, `META_CAPI_TOKEN`, `META_TEST_EVENT_CODE`, `GADS_MANAGER_ID`, `GADS_CLIENT_ID` (10 digits,
no hyphens), `GADS_CONVERSION_ACTION_ID`. (No code reads them yet; Phase 10 adds them to `env.ts` and
`.env.example`.)

Zain also installs the Google Cloud CLI (`gcloud`) if it isn't there.

### B. Spike D runbook

Run from the repo root. Responses go to a scratch folder first and are redacted before they are committed.

```sh
pnpm exec tsx docs/evidence/phase-8/spike-d/build-requests.ts
OUT=$(mktemp -d); T=docs/evidence/phase-8/spike-d
set -a; . ./.env; set +a
```

**B1. Meta: one test event** (open Events Manager → the dataset → Test events first).

```sh
jq -c --argjson now "$(date +%s)" '.data[0].event_time = $now | .data' "$T/meta-test-event.json" > "$OUT/meta-data.json"
printf 'form-string = "access_token=%s"\n' "$META_CAPI_TOKEN" | curl -sS -K - \
  --form-string "test_event_code=$META_TEST_EVENT_CODE" -F "data=<$OUT/meta-data.json" \
  -o "$OUT/meta-response.json" -w '%{http_code}\n' \
  "https://graph.facebook.com/v27.0/$META_DATASET_ID/events"
cat "$OUT/meta-response.json"
```

Save: the HTTP status, the response (`events_received`, `messages`, `fbtrace_id`, or the error as returned), and a
screenshot of the Test events tab with the account name and IDs covered.

**B2. Google auth.**

```sh
gcloud auth application-default login \
  --client-id-file="<path to the OAuth client JSON, outside the repo>" \
  --scopes="https://www.googleapis.com/auth/datamanager,https://www.googleapis.com/auth/cloud-platform"
send() { # send <body file> <response file>; the token goes through stdin, never argv
  printf 'header = "Authorization: Bearer %s"\n' "$(gcloud auth application-default print-access-token)" |
    curl -sS -K - -H 'Content-Type: application/json' --data-binary "@$1" -o "$2" -w '%{http_code}\n' \
      https://datamanager.googleapis.com/v1/events:ingest
}
fill() { # fill <template> <out>: account IDs, and an event time one hour ago
  jq --arg c "$GADS_CLIENT_ID" --arg m "$GADS_MANAGER_ID" --arg a "$GADS_CONVERSION_ACTION_ID" \
     --arg t "$(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ)" \
     '.destinations[0].operatingAccount.accountId = $c | .destinations[0].loginAccount.accountId = $m
      | .destinations[0].productDestinationId = $a | .events[].eventTimestamp = $t' "$1" > "$2"
}
```

If Google answers 403 about a quota project, add `-H "x-goog-user-project: <project ID>"` and record that it was
needed. (**UNVERIFIED**: not tried.)

**B3. userData, `validateOnly` only.** Check that the file says `"validateOnly": true` before sending: this body
carries `userData` and must never be ingested.

```sh
fill "$T/google-1-validate-userdata.json" "$OUT/g1.json"
jq -e '.validateOnly == true' "$OUT/g1.json" && send "$OUT/g1.json" "$OUT/g1-response.json"; cat "$OUT/g1-response.json"
```

**B4. Three consent states, no userData.** At least 6 hours after the conversion action was created. First as
`validateOnly`, then the real ingest. The check refuses a body with `userData` or a `gclid` that isn't labelled
synthetic ([ADR 0004](../../adr/0004-google-data-manager.md#the-ingest-rule)).

```sh
fill "$T/google-2-consent-ingest.json" "$OUT/g2.json"
send "$OUT/g2.json" "$OUT/g2-validate-response.json"; cat "$OUT/g2-validate-response.json"
# Only if that passed:
jq '.validateOnly = false' "$OUT/g2.json" > "$OUT/g2-live.json"
jq -e '(.events | length == 3) and all(.events[]; (has("userData") | not)
       and (.adIdentifiers.gclid | startswith("synthetic-gclid-")))' "$OUT/g2-live.json" &&
  send "$OUT/g2-live.json" "$OUT/g2-ingest-response.json"; cat "$OUT/g2-ingest-response.json"
```

If one event fails request validation, none is processed. Save the error as returned. If the made-up `gclid` itself
is refused at this stage, **stop**: that is a finding, and the ingest rule needs a decision before anything changes.

One request holds all three events, so the diagnostics report them by record index. If the result can't be tied to
a consent state (one reason, no indexes), send the three as three separate requests, with new `transactionId`s
(change `spike-d-…` in `build-requests.ts`), and record both rounds.

**B5. Poll** with the `requestId`: first after 30 minutes, then waiting ×1.3 longer each time (at most 60
minutes apart), for up to 24 hours, until the status is `SUCCESS`, `PARTIAL_SUCCESS` or `FAILED`.

```sh
RID=$(jq -r .requestId "$OUT/g2-ingest-response.json")
printf 'header = "Authorization: Bearer %s"\n' "$(gcloud auth application-default print-access-token)" |
  curl -sS -K - -o "$OUT/g2-status-$(date -u +%H%M).json" -w '%{http_code}\n' \
    "https://datamanager.googleapis.com/v1/requestStatus:retrieve?requestId=$RID"
```

**B6. Record and decide.**

- Commit the redacted requests and every response to this folder: account, action, dataset and project IDs become
  `<redacted>`; no token ever; `requestId` and `fbtrace_id` may stay.
- List the ingest here (date, `requestId`, 3 events, `transactionId`s, consent sent, final status), as the ingest
  rule requires.
- Write what Google reported for each consent state, then confirm or change rule R3 in
  [ADR 0005](../../adr/0005-routing-policy.md) as `routing-2`. A status still `PROCESSING` after 24 hours is
  recorded as `unknown`.
- Check the UNVERIFIED items this answers: the reason Google gives a synthetic `gclid` (ADR 0004). Separately, with
  two HubSpot service keys, check that their `sourceId`s differ (signal design, section 6).

### C. Decisions to make before Phase 10

1. The rehab site and Google: its customer data policy bars conversion information about health; whether that
   covers a click-ID-only import is unverified (ADR 0005, R6).
2. One Meta dataset or two (the sensitive site shouldn't share one: signal design, section 2).
3. Whether `routing-1`'s two stricter rules stay: nothing sent without granted consent (R3) and nothing without the
   platform's own click ID (R5).

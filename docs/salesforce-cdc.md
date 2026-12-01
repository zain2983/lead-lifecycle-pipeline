# Salesforce Change Data Capture: setup, and what is unproven

The adapter ([ADR 0014](adr/0014-salesforce-cdc.md)) was built and tested **offline**. No Salesforce org exists,
and **there is no live subscription client**: following the steps below prepares an org, but nothing in this repo
can connect to it yet. The menu names come from Salesforce's documentation (read 2026-12-01) and haven't been
clicked through.

## What exists

| Part                                             | Where                                              | State                                                 |
| ------------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------- |
| Event parser, `sf-stage-1` mapping               | `packages/crm-salesforce`                          | tested on fixtures modelled on the documentation      |
| Storage, links, gap re-read, replay cursor       | `packages/crm-salesforce`, three tables            | tested on local Postgres                              |
| Intake (store, queue, cursor in one transaction) | `apps/worker/src/salesforce.ts`                    | tested with the fake event bus; **nothing starts it** |
| Conversion from a stored change                  | `packages/destinations/delivery/src/salesforce.ts` | tested with fake Meta and Google                      |
| Live `PubSubClient`                              | none                                               | **not built**                                         |
| Live `SalesforceRecordReader`                    | none                                               | **not built**                                         |

## Setup, for a free Developer Edition org

Synthetic records only, as everywhere in this repo: addresses on `example.com`, `example.org` or `example.net`,
phones `+1 201-555-01xx`. Sign up for a Developer Edition at
[developer.salesforce.com/signup](https://developer.salesforce.com/signup); don't add billing or an add-on licence.

### 1. Turn on change events

Setup → Quick Find → **Change Data Capture** → move **Lead** and **Opportunity** to the selected entities → Save.
Up to five entities can be selected without an add-on
([select objects](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-select-objects.html)).
Don't select more: the adapter stores only these two.

### 2. An integration user

Create a separate API-only user for the pipeline (never your own login). It needs:

- the permissions the
  [security page](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-security-considerations.html)
  lists for subscribing to Lead and Opportunity changes, and API access;
- field-level read access to `Lead.Email`, `Status`, `IsConverted`, `ConvertedContactId`,
  `ConvertedOpportunityId`, `Opportunity.StageName` and `Amount`. A field the subscriber can't see is **left out
  of the event** without an error, so a missing permission looks like "nothing changed".

Which licence a Developer Edition offers for such a user is unconfirmed.

### 3. An app to sign in with

New connected apps can't be created by default since Spring '26, so use an **external client app**
([note](https://developer.salesforce.com/docs/platform/sfdx-dev/guide/sfdx-dev-auth-connected-app.html)):

1. Setup → **External Client App Manager** → new app, OAuth enabled, with the API scope.
2. Enable the **client credentials flow** and set the run-as user to the integration user
   ([flow](https://help.salesforce.com/s/articleView?id=xcloud.remoteaccess_oauth_client_credentials_flow.htm&type=5)).
3. The token request goes to your **My Domain** URL (`login.salesforce.com` isn't supported for this flow). There
   is no refresh token: ask again when it expires.
4. Keep the consumer key and secret in `.env` only. No variable for them exists yet; add them to
   `packages/core/src/env.ts` and `.env.example` with the client.

### 4. IDs and settings

18-character IDs are required; Setup pages often show 15. In Developer Console, run
`SELECT Id FROM Organization` and `SELECT Id, Username FROM User`.

| Variable                          | Value                                                              | Default              |
| --------------------------------- | ------------------------------------------------------------------ | -------------------- |
| `SALESFORCE_ORG_ID`               | the org's ID; unset means Salesforce is off                        |                      |
| `SALESFORCE_INTEGRATION_USER_IDS` | the integration user (required)                                    |                      |
| `SALESFORCE_CLIENT_NAMES`         | the `Sforce-Call-Options` client name any write of ours would send | none                 |
| `SALESFORCE_SALES_USER_IDS`       | the people whose stage changes count                               | none: nothing counts |
| `SALESFORCE_SALES_SIM_USER_IDS`   | a separate user a simulator writes as                              | none                 |
| `SALESFORCE_PERSON_CLIENT_NAMES`  | `changeOrigin` clients that mean the UI                            | `SfdcInternalAPI`    |
| `SALESFORCE_MQL_LEAD_STATUSES`    |                                                                    | none                 |
| `SALESFORCE_SQL_LEAD_STATUSES`    |                                                                    | `Closed - Converted` |
| `SALESFORCE_SHOWED_STAGES`        | e.g. a `Meeting Showed` stage you add                              | none                 |
| `SALESFORCE_WON_STAGES`           |                                                                    | `Closed Won`         |

Check the real picklist values under Object Manager → Lead → Lead Status and Opportunity → Stage.

`sweeper.yml` and `reconcile.yml` pass these as optional GitHub **repository variables** of the same names. Unset,
the sweeper dead-letters any Salesforce job as `config` (it can be replayed), and the reconciliation can't explain
a change that was never queued.

### 5. The client still to write

Behind `PubSubClient` (`packages/crm-salesforce/src/pubsub.ts`), from the
[proto file](https://github.com/forcedotcom/pub-sub-api/blob/main/pubsub_api.proto):

- gRPC `Subscribe` on `/data/ChangeEvents`, with `accesstoken`, `instanceurl` and `tenantid` metadata, to
  Salesforce's Pub/Sub endpoint (take the host and port from its documentation);
- `GetSchema` per schema ID, Avro decoding, and expansion of the `changedFields`, `nulledFields` and `diffFields`
  [bitmaps](https://developer.salesforce.com/docs/platform/pub-sub-api/guide/event-deserialization-considerations.html)
  into field names (the parser refuses raw bitmaps);
- flow control (`num_requested`), reconnecting, and the keepalive batches;
- `…replayid.corrupted` → `ReplayIdInvalidError`.

Then a process that calls `consumeSalesforce` in a loop, `rereadSalesforceGaps` on a timer (which needs the REST
record reader), and an alert for the cases below.

## Operating notes

| Situation                         | What happens                                                                                    | What a person does                                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Worker off for more than 72 hours | the stored replay ID is refused; `replay_refused_at` is set and a line says changes may be lost | compare stages in Salesforce with `conversion_event` for the gap                                                  |
| An event doesn't parse            | the batch isn't stored and the cursor doesn't move: the subscription stalls                     | fix the parser within 72 hours                                                                                    |
| Gap event                         | row with `reread_status = pending` until re-read; never a conversion                            | check the record's history if a stage may have been missed                                                        |
| `GAP_OVERFLOW` or a wildcard ID   | `resync_needed`; nothing resyncs                                                                | resync by hand                                                                                                    |
| `outcome = not_linked`            | queued again if a link appears                                                                  | link by hand (`salesforce_record_link`, `matched_by = 'manual'`); queueing it again afterwards has no command yet |
| `outcome = not_a_sales_user`      | no conversion                                                                                   | add the user if they are one, then replay (no command yet)                                                        |

## Limits

- A Lead record is linked by email only when a change carries the address (its creation, or a change of email).
  One that arrives before our lead exists stays unlinked until then.
- An opportunity created directly (not by converting a lead) has no link, so it never converts.
- A lead in both HubSpot and Salesforce can be counted twice for `showed` and `closed_won` (ADR 0014).
- Without a record reader, a won opportunity has a value only if the same change set `Amount`.
- Deleting a record in Salesforce purges nothing here. No name, email or phone from Salesforce is stored; record
  and user IDs are.
- The console's delivery pages and `ops backfill` know only HubSpot changes.

## Unproven (everything that needs an org)

1. That a decoded live event parses: field presence, `nulledFields` spelling, `commitUser` on every event.
2. What `changeOrigin` Lightning Experience, flows, Apex and data loads send. If Lightning's client isn't
   `SfdcInternalAPI`, every person's change is refused (it fails closed); read one real event first.
3. That the default picklist values match the org.
4. Subscribing, authentication, bitmap decoding, replay and the real error codes.
5. Gap events: whether `transactionKey` and `sequenceNumber` stay unique for ones raised at the database layer.
6. Lead conversion end to end, including the order of its four events.
7. Throughput: a merged event with thousands of records is one transaction.

**First live check:** subscribe from `EARLIEST`, create a synthetic lead, convert it, move the opportunity to
`Closed Won` in Lightning, and save the four decoded events (user and record IDs redacted) under
`docs/evidence/phase-16/` before trusting any rule above.

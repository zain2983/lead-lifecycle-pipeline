# 0014. Salesforce as a second CRM source, through Change Data Capture

- **Status:** accepted for building the Phase 16 adapter **offline**. No Salesforce org exists: nothing here has
  been run against Salesforce. Fixtures are built from Salesforce's documentation, and the live subscription is
  untested
- **Date:** 2026-12-01. Salesforce pages read the same day
- **Mapping version:** `sf-stage-1` (`@repo/crm-salesforce`). Routing is unchanged by this ADR

## Context

Conversion events come only from HubSpot webhooks: `crm_event`, a job per `conversion-*` queue, then
`conversion_event` and the delivery ledger. A second CRM has to end in the same place, with the same rules about
who recorded a sales outcome, the same event ID and the same ledger.

## Platform facts this rests on

| Fact                                                                                                                                                                                                                                                             | Source                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A change event carries `ChangeEventHeader` (`entityName`, `recordIds`, `changeType`, `changeOrigin`, `transactionKey`, `sequenceNumber`, `commitTimestamp`, `commitNumber`, `commitUser`, `nulledFields`, `diffFields`, `changedFields`) and the record's fields | [message structure](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-message-structure.html), [header fields](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-event-fields-header.html)                                              |
| `transactionKey` identifies a transaction; `sequenceNumber` starts at 1 and orders the changes inside it                                                                                                                                                         | header fields                                                                                                                                                                                                                                                                                 |
| One event can cover several records (`recordIds`) when the same change hit them in one second; some field type conversions send a wildcard ID (`001*`)                                                                                                           | header fields, [merged events](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-subscribe-merged-events.html)                                                                                                                                                     |
| `changeOrigin` is filled only for API clients and Lightning Experience: `com/salesforce/api/<api>/<version>;client=<id>`, the client part only if the caller set it in the `Sforce-Call-Options` header                                                          | header fields                                                                                                                                                                                                                                                                                 |
| Gap events (`GAP_CREATE`, `GAP_UPDATE`, `GAP_DELETE`, `GAP_UNDELETE`) carry record IDs and no field values; the subscriber re-reads the records                                                                                                                  | [gap events](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-other-events-gap.html)                                                                                                                                                                              |
| Past 100,000 changes in one transaction there is one `GAP_OVERFLOW` event per entity, with the empty record ID `000000000000000AAA`; the documented recovery is a resync of the entity                                                                           | [overflow events](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-other-events-overflow.html), [replication steps](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-replication-steps.html)                                          |
| Events are stored in commit order and kept 72 hours                                                                                                                                                                                                              | [storage and delivery](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-subscribe-delivery.html), [durability](https://developer.salesforce.com/docs/platform/pub-sub-api/guide/event-message-durability.html)                                                    |
| A replay ID is opaque, not contiguous and not guaranteed unique across org maintenance; a subscriber stores the last processed one and resumes with `ReplayPreset.CUSTOM`; an invalid or expired one is `INVALID_ARGUMENT` (`…replayid.corrupted`)               | [durability](https://developer.salesforce.com/docs/platform/pub-sub-api/guide/event-message-durability.html), [errors](https://developer.salesforce.com/docs/platform/pub-sub-api/guide/handling-errors.html), [proto](https://github.com/forcedotcom/pub-sub-api/blob/main/pubsub_api.proto) |
| In the Pub/Sub API every field is present, unchanged ones empty; `changedFields`, `nulledFields` and `diffFields` are hex bitmaps over the Avro schema, which the subscriber decodes                                                                             | [deserialization](https://developer.salesforce.com/docs/platform/pub-sub-api/guide/event-deserialization-considerations.html)                                                                                                                                                                 |
| A lead conversion is one transaction: account, contact and opportunity created, then the lead updated with `IsConverted`, `ConvertedContactId`, `ConvertedOpportunityId` and its converted status                                                                | [lead conversion](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-standard-objects-lead-conversion.html)                                                                                                                                                         |
| Without an add-on, five entities can be selected for change events                                                                                                                                                                                               | [select objects](https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-select-objects.html)                                                                                                                                                                            |

## Decision

### 1. CDC through the Pub/Sub API

|                                | CDC (chosen)                                         | Polling (`getUpdated`, SOQL)                                                                                                      | Outbound Messages                                                                                                                                  |
| ------------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who made the change            | `commitUser`, `changeOrigin` on every event          | only the record's last modifier at read time                                                                                      | not in the record fields sent unless added to the message                                                                                          |
| Intermediate stages            | each committed change is an event                    | lost between two polls                                                                                                            | one notification per rule firing                                                                                                                   |
| Missed while the worker is off | replayed for 72 h                                    | [30 days of IDs](https://developer.salesforce.com/docs/platform/api-rest/guide/resources-getupdated.html), values as they are now | retried to an endpoint that must be public                                                                                                         |
| Duplicates                     | deduped on the header                                | the poller's own bookkeeping                                                                                                      | [possible; dedupe on notification ID](https://developer.salesforce.com/docs/platform/api/guide/sforce-api-om-outboundmessaging-notifications.html) |
| Fits this pipeline             | the local worker connects outward, as it does to Sim | spends API calls when nothing changed                                                                                             | needs a SOAP endpoint and org-side rules per object                                                                                                |

The two linked cells rest on those pages; the rest of the comparison is general knowledge, **unconfirmed** here.

The deciding point is attribution: a primary signal must be one a person recorded (decision 4), at the time it
happened. Polling can't say either. The cost of CDC is a long-lived gRPC client with Avro decoding, and a hard
72-hour window.

### 2. One stored row per record per change, deduped on the header

`salesforce_change_event` holds one row per `(orgId, entityName, transactionKey, sequenceNumber, recordId)`,
hashed into `dedupe_key` and inserted with `ON CONFLICT DO NOTHING` in the same transaction as the job and the
cursor. A merged event becomes one row and one job per record. Only `Lead` and `Opportunity` are stored.

The **replay ID is a cursor, not a dedupe key** (it isn't guaranteed unique). `salesforce_replay_cursor` holds the
last one per org and topic. After a crash the subscription resumes after it, and anything seen twice collides on
`dedupe_key`. If Salesforce refuses the stored ID, the subscriber records that on the cursor row, restarts from
`EARLIEST` and says that changes may be lost: nothing here can know what fell out of the window.

**Data minimisation:** a row keeps the header and an allow-list of fields (`Status`, `IsConverted`,
`ConvertedContactId`, `ConvertedOpportunityId`; `StageName`, `Amount`). Names, emails and phones are not stored.
This differs from `crm_event`, which keeps the payload as received. An event that doesn't parse stops the
subscription without advancing the cursor: a visible stall instead of a silent loss.

### 3. Linking a record to a `Lead`

`salesforce_record_link` maps `(orgId, recordId)` to one lead. It is made:

- **by email**, when a `Lead` change carries a reserved-domain address that matches stored, unpurged leads of at
  most one site; the oldest submission gets the link (as for HubSpot contacts). The address is used and dropped.
- **by conversion**: a linked Salesforce lead's `ConvertedOpportunityId` and `ConvertedContactId` get the same lead.

No lead is created from Salesforce. A stage change whose record has no link is recorded as `not_linked`; when a
link appears, the waiting stage changes are queued again. That matters because the opportunity's creation arrives
before the lead update that links it. A link is never moved.

### 4. Who recorded it, and our own writes

HubSpot says who changed a property with `changeSource`. Salesforce gives `commitUser` and `changeOrigin`. The
rule, which fails closed:

1. `commitUser` is a listed **integration user**, or `changeOrigin`'s `client=` is one of **our client names** →
   ignored. This is the equivalent of dropping our own `INTEGRATION` writes. Both checks, because `changeOrigin` is
   empty for some paths and its client part is optional.
2. `commitUser` is a listed **sales simulator user** → `simulated_sales`.
3. `commitUser` is a listed **sales user** and `changeOrigin` is empty or its client is a listed first-party client
   (default `SfdcInternalAPI`, as in the documentation's examples) → `person`.
4. Anything else → no conversion.

A user list is needed because Salesforce has no "a person did this" flag: an Apex trigger or a flow runs as the
user who set it off, and an integration can sign in as anyone. With an org
configured, the worker refuses to start without an integration user, or with one user in two lists.

**Unconfirmed:** which `changeOrigin` a change made in Lightning Experience carries (the documentation says it is
populated, and its examples show `client=SfdcInternalAPI/`); whether the trailing slash is always there; what an
automation's change carries.

### 5. Stage mapping (`sf-stage-1`)

| Change                                                                        | Stage  | Action (`rehab`)            | Tier      |
| ----------------------------------------------------------------------------- | ------ | --------------------------- | --------- |
| `Lead.Status` becomes a configured MQL status (none by default)               | mql    | `mql` (`qualified_call`)    | secondary |
| `Lead.Status` becomes `Closed - Converted`                                    | sql    | `sql_accepted` (`verified`) | primary   |
| `Opportunity.StageName` becomes a configured "showed" stage (none by default) | showed | `showed`                    | primary   |
| `Opportunity.StageName` becomes `Closed Won`                                  | won    | `closed_won` (`admit`)      | primary   |

The stage → action table moves to `@repo/core` so both CRMs share it. A change counts only on `CREATE`, or on
`UPDATE` with the field in `changedFields`. `DELETE`, `UNDELETE` and `SNAPSHOT` convert nothing. Picklist values
differ between orgs; the two defaults are standard values (`Closed - Converted` appears in the lead conversion
example), **unconfirmed** against a live org.

### 6. The same event, route and ledger

- `conversion_event.event_id` is `conversionEventId(lead, action, occurrence)`, with the opportunity ID as the
  occurrence of a repeatable action. No timestamp, so a replay gives the same ID.
- `event_time` is `commitTimestamp`. Routing is ADR 0005's, against the lead's own facts.
- The job is a new `salesforce_change` kind on the two `conversion-*` queues, keyed per record
  (`sf:<org>:<recordId>`). Delivery is unchanged.
- An opportunity's `Amount` is in the event only if it changed. Otherwise the worker asks the record reader; with
  no reader, the event has no value (never an invented one).
- `conversion_event.crm_event_id` stays null; the change row points at the conversion event instead.

### 7. Gaps

A gap event is stored with `reread_status = pending` and never converts. A `SalesforceRecordReader` re-reads each
record; the answer is stored on the row and may add a link. It still converts nothing: a re-read shows the value
now, not who set it or when. Overflow events and wildcard IDs are stored as `resync_needed`; no resync is built.

Unlike Salesforce's replication advice, later full change events of a record with a pending gap are processed:
this pipeline reads each event's own new value and author, and keeps no replica that could be overwritten.

## Consequences

- **A lead in both CRMs can be counted twice** for repeatable actions: a HubSpot deal and a Salesforce
  opportunity are different occurrence keys. Once-per-lead actions still collapse into one. One CRM should be the
  record of sales stages per site; nothing enforces that.
- As with HubSpot, two changes to one once-per-lead action processed in reverse keep the first-processed time.
- No gRPC client ships. It needs three runtime dependencies (gRPC, protobuf, Avro) and bitmap decoding that can't
  be checked without an org. `PubSubClient` is the interface, and a fixture-driven fake is its only
  implementation.
- A Salesforce record deletion doesn't purge the lead. Privacy deletion stays HubSpot's webhook.
- Reconciliation counts these changes at `stage_events` since `recon-2` ([ADR 0013](0013-reconciliation-counting.md)); `ops trace` doesn't walk them yet.

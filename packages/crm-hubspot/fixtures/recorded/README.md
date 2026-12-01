# Recorded HubSpot fixtures

Real payloads from the `demo` developer test account, sanitized. Everything else in `../` is hand-written;
`test/recorded-contract.test.ts` checks each hand-written fixture has the same keys and types as its recorded twin.

## Webhooks (`webhook-*.json`)

Source: four events HubSpot delivered to the local webhook route during the live run (the `raw_payload` column of
the local `crm_event` table, read-only), recorded 2026-11-28. Each file is a one-event array. Where several
events shared a delivery, the original batch grouping was not stored, so none is reconstructed.

| File                               | Event                                                                 |
| ---------------------------------- | --------------------------------------------------------------------- |
| `webhook-creation.json`            | `object.creation` (contact, `objectTypeId` `0-1`)                     |
| `webhook-lifecyclestage-lead.json` | `contact.propertyChange`, `lifecyclestage` = `lead`                   |
| `webhook-lifecyclestage-mql.json`  | `contact.propertyChange`, `lifecyclestage` = `marketingqualifiedlead` |
| `webhook-privacy-deletion.json`    | `contact.privacyDeletion`                                             |

Changed: `portalId`, `appId`, `subscriptionId`, `eventId`, `objectId` and `sourceId` replaced by stable fake
numbers of the same type and length class (one fake object ID for all four, as the original had one contact).
Kept as recorded: every key, type, nesting, `occurredAt`, `changeSource`, `changeFlag`, `propertyName`,
`propertyValue`, `attemptNumber`. Signatures and timestamp headers were never stored, so no signature is
recorded: the contract test signs these bodies with a synthetic secret.

## REST (`api/`)

Fresh calls on 2026-12-01 with the `demo` service key (read-only GETs), same envelope as `../api/`.

- `contacts-get.200.json`: a contact HubSpot already held. Email, names, IDs replaced with synthetic values
  (`example.com`); dates, `null`s and the key set kept.
- `contacts-get.404.json`: the body is HubSpot's HTML error page, kept verbatim; no headers other than
  `content-type` kept.

Not recorded: OAuth token refresh. It needs the stored refresh token and the app client secret; a refresh
answer is a credential, and the recorded token store is not something to read for a fixture. The three OAuth
fixtures stay `source: "docs"`.

## What the recordings corrected

- Real events have `changeFlag` (`CREATED`, `DELETED`) on creation and privacy-deletion events.
- `sourceId` for an integration change is a bare numeric string, not `userId:<n>`.
- `contact.privacyDeletion` has no `sourceId`, and its `changeSource` was `CRM_UI` (hand-written guess: `GDPR`).
- The docs disagree resolved: events use `subscriptionType` and `occurredAt`.
- A missing contact answers 404 with an HTML body, not JSON.
- A contact response has a top-level `url` key.

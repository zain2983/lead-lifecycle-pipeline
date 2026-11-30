# Phase 16: Salesforce Change Data Capture, offline

**Nothing here touched Salesforce.** No org exists. Events are fixtures written from Salesforce's documentation;
the event bus, the record reader, Meta and Google are in-process fakes. Postgres (17.12, local Docker) and
pg-boss are real. The live subscription is **untested and not built** ([setup and unproven items](../../salesforce-cdc.md)).
The `accepted` and `pending` states in these tests are answers from the fakes, not from any platform.

Produced 2026-12-01 on macOS, Node 26.5.0 (the repo asks for ≥ 22.12; CI uses 24, not run here), Vitest 5.1.2,
from the worktree of branch `feat/salesforce-cdc`:

```
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter @repo/crm-salesforce exec vitest run --reporter=verbose
pnpm --filter @repo/worker exec vitest run test/salesforce.test.ts test/conversions.test.ts --reporter=verbose
```

## What the brief asked to see

| Case                                                             | Result in the tests                                                                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A stage change                                                   | one `conversion_event`, one send to each fake destination                                                                                                     |
| The same change replayed (new replay ID, whole stream, same job) | nothing new                                                                                                                                                   |
| Out-of-order commits (two different actions)                     | each event keeps its own commit time. Two changes to one action processed in reverse keep the first-processed time (ADR 0014); no Salesforce test covers that |
| A change by the integration user, or an unlisted user            | no conversion                                                                                                                                                 |
| A gap event, before and after its re-read                        | stored, never a conversion                                                                                                                                    |
| Several `recordIds` in one event                                 | one row and one conversion per linked record; an unlinked one says `not_linked`                                                                               |

## `@repo/crm-salesforce` (verbatim, durations removed)

```
 ✓ test/pubsub.test.ts > the fake event bus > replays after a stored ID, and refuses one that has expired
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > reads a lead conversion: one transaction, ordered by sequence number
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > reads gap, overflow and merged events
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > keeps the email apart from what may be stored, and drops every other field
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > keeps no fields of an object it doesn't handle
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > reads the header table's spelling of nulledFields too
 ✓ test/events.test.ts > parseChangeEvent, on events shaped like the documentation's > refuses a bad event, naming fields and never values
 ✓ test/events.test.ts > salesforceDedupeKey > is stable, and differs by every part of the identity
 ✓ test/mapping.test.ts > mapSalesforceChange (docs/adr/0014) > maps stages by vertical, as for HubSpot
 ✓ test/mapping.test.ts > mapSalesforceChange (docs/adr/0014) > counts a field only when this change set it
 ✓ test/mapping.test.ts > mapSalesforceChange (docs/adr/0014) > ignores our own writes, by user or by client name
 ✓ test/mapping.test.ts > mapSalesforceChange (docs/adr/0014) > needs a listed user, and a person's own client
 ✓ test/mapping.test.ts > mapSalesforceChange (docs/adr/0014) > reads the client out of changeOrigin
 ✓ test/mapping.test.ts > salesforceConfig fails closed > defaults to the standard converted status and won stage, with no mql or showed
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { integrationUserIds: '' }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { salesUserIds: '005fkfjdWxgrYacphZ' }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { …(1) }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { salesUserIds: '005G8DybpJVX2j5' }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { orgId: '00D' }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { …(1) }
 ✓ test/mapping.test.ts > salesforceConfig fails closed > refuses { showedStageNames: 'Closed Won' }
 ✓ test/store.test.ts > storing a change > stores one row per record, once, whatever replay ID a repeat has
 ✓ test/store.test.ts > storing a change > stores no name, email or phone, and no other object
 ✓ test/store.test.ts > storing a change > is held to the allow-list and to gaps never converting by the database
 ✓ test/store.test.ts > linking to a lead > links a Lead record by email, then what its conversion names
 ✓ test/store.test.ts > linking to a lead > follows a conversion stored before its lead record was linked
 ✓ test/store.test.ts > linking to a lead > guesses nothing: unreserved, unknown or several sites
 ✓ test/store.test.ts > linking to a lead > never moves a link
 ✓ test/store.test.ts > gap events and their re-read > records them, re-reads what names a record, and keeps what didn't answer
 ✓ test/store.test.ts > the replay cursor > keeps the last ID, and when one was refused
 Test Files  4 passed (4)
      Tests  30 passed (30)
```

## Worker path (verbatim, durations removed)

```
 ✓ test/conversions.test.ts > conversion wiring > consumes nothing without the HubSpot app's credentials, and says so
 ✓ test/conversions.test.ts > conversion wiring > consumes both queues, each destination waiting until it has credentials
 ✓ test/conversions.test.ts > Salesforce wiring > refuses to start with an org and no integration user
 ✓ test/salesforce.test.ts > an opportunity's stage change > records one conversion and sends it once to each destination
 ✓ test/salesforce.test.ts > an opportunity's stage change > does nothing new when the same change is delivered or handled again
 ✓ test/salesforce.test.ts > an opportunity's stage change > takes each change's own commit time, whatever order they arrive in
 ✓ test/salesforce.test.ts > an opportunity's stage change > is sent under neutral names with a fixed value on a sensitive site
 ✓ test/salesforce.test.ts > an opportunity's stage change > is retried when the amount can't be read
 ✓ test/salesforce.test.ts > changes that don't count > ignores our integration user, and a user who isn't listed
 ✓ test/salesforce.test.ts > changes that don't count > records a gap event and converts nothing, even after the re-read
 ✓ test/salesforce.test.ts > several records and late links > makes one conversion per record of a merged event
 ✓ test/salesforce.test.ts > several records and late links > converts a stage change that arrived before its opportunity was linked
 ✓ test/salesforce.test.ts > several records and late links > queues a waiting change when a re-read makes the link
 ✓ test/salesforce.test.ts > the subscription > resumes after the stored replay ID
 ✓ test/salesforce.test.ts > the subscription > says so when the stored replay ID is refused, and starts from the earliest event
 ✓ test/salesforce.test.ts > the subscription > stores nothing of a batch with an unreadable event, and doesn't move past it
 Test Files  2 passed (2)
      Tests  16 passed (16)
```

## The whole suite (`turbo run test --concurrency=2 --force`)

```
@repo/core:test: Tests 84 passed (84)
@repo/dest-google-datamanager:test: Tests 38 passed (38)
@repo/dest-meta-capi:test: Tests 27 passed (27)
@repo/synthetic:test: Tests 28 passed (28)
@repo/capture:test: Tests 13 passed (13)
@repo/identity:test: Tests 36 passed (36)
@repo/db:test: Tests 75 passed (75)
@repo/worker:test: Tests 57 passed | 3 skipped (60)
@repo/web:test: Tests 131 passed (131)
@repo/queue:test: Tests 44 passed (44)
@repo/crm-salesforce:test: Tests 30 passed (30)
@repo/crm-hubspot:test: Tests 123 passed (123)
@repo/agent-runtime:test: Tests 47 passed (47)
@repo/evals:test: Tests 47 passed (47)
@repo/corrections:test: Tests 12 passed (12)
@repo/delivery:test: Tests 50 passed (50)
 Tasks:    19 successful, 19 total
Cached:    0 cached, 19 total
```

`pnpm lint` and `pnpm typecheck` passed; `rls.test.ts` (the three new tables) and `pii-logs.test.ts` are part of
the suite. `pnpm secrets:check` found nothing.

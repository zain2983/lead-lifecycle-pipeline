# lead-lifecycle-pipeline

A synthetic ad click becomes a lead. An AI triage workflow, running on self-hosted [Sim](https://github.com/simstudioai/sim),
proposes a disposition with evidence for every field, and a person approves it before anything is written to the CRM
(HubSpot). Sales outcomes recorded in the CRM go back to the ad platforms (Meta Conversions API and Google Data
Manager API) as consent-aware, deduplicated conversions, and a daily reconciliation accounts for every record at
every hop.

**Status:** early build. Everything here is synthetic. Platform responses are shown exactly as they came back,
including errors and test-mode results.

## Layout

```
apps/web        Next.js: demo sites, API routes, operator console, case studies (port 3100)
apps/worker     local worker and operations CLIs
packages/*      core, db (Prisma 7), queue (pg-boss), crm-hubspot, agent-runtime (Sim v2 API client),
                synthetic, capture, identity, destinations/*, corrections, reconciliation
sim/            the triage workflow as code (Sim CLI source directory)
evals/          labelled cases, deterministic scorers, recordings, reports and the version gate (evals/README.md)
infra/          local Postgres; self-hosted Sim
docs/           ADRs, evidence from real platforms, QA write-ups
```

## Data model

Postgres through Prisma 7 ([`packages/db/prisma/schema.prisma`](packages/db/prisma/schema.prisma)). It holds the
leads and triage runs, and the conversion side: attribution sessions, consent, identifiers, conversion events,
deliveries, corrections and reconciliation (delivery and corrections are built against fakes only; reconciliation
isn't built yet). pg-boss keeps its own tables in the `pgboss` schema, outside Prisma. A few rules live in the migrations as
CHECK constraints and triggers: reserved-domain emails only; a timed-out run or send is `unknown`; a decision always
has an approver and a time; an agent-approved event is never primary; consent records and delivery attempts are
append-only; and purging a lead deletes its hashed identifiers.

The diagram is generated from the schema (`pnpm --filter @repo/db erd`), and a test fails if it is stale.

<!-- erd:start -->
```mermaid
erDiagram
  Heartbeat {
    BigInt id PK
    String source
    String detail "nullable"
    DateTime createdAt
  }
  RateLimitWindow {
    String route
    String clientHash
    DateTime windowStart
    Int count
  }
  OAuthToken {
    BigInt id PK
    BigInt portalId UK
    Bytes refreshTokenCiphertext
    Bytes refreshTokenIv
    Bytes refreshTokenAuthTag
    String[] scopes
    DateTime accessTokenExpiresAt "nullable"
    DateTime createdAt
    DateTime updatedAt
    String installedVia
    DateTime lastRefreshedAt "nullable"
    DateTime refreshTokenRotatedAt "nullable"
    Json lastRefreshError "nullable"
    DateTime lastRefreshErrorAt "nullable"
  }
  Site {
    String id PK
    String key UK
    String name
    String domain UK
    Vertical vertical
    String timeZone
    Boolean sensitive
    Json routingConfig
    DateTime createdAt
    DateTime updatedAt
  }
  Lead {
    String id PK
    String siteId FK "nullable"
    String sessionId "nullable"
    LeadSource source
    String browserEventId UK "nullable"
    String email "nullable"
    String firstName "nullable"
    String lastName "nullable"
    String phone "nullable"
    String companyName "nullable"
    String jobTitle "nullable"
    String message "nullable"
    Json submission "nullable"
    DateTime submittedAt
    String submittedTimeZone
    String submittedAtLocal
    BigInt hubspotTargetPortalId "nullable"
    BigInt hubspotPortalId "nullable"
    BigInt hubspotContactId "nullable"
    TriageDisposition triageDisposition "nullable"
    DateTime dispositionAt "nullable"
    String syntheticKey "nullable"
    DateTime piiPurgedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  CrmEvent {
    BigInt id PK
    String dedupeKey UK
    BigInt portalId
    BigInt appId "nullable"
    BigInt subscriptionId
    String subscriptionType
    String objectTypeId "nullable"
    BigInt objectId
    String propertyName "nullable"
    String propertyValue "nullable"
    BigInt eventId
    DateTime occurredAt
    String changeSource "nullable"
    String sourceId "nullable"
    Int attemptNumber
    Json rawPayload
    DateTime receivedAt
    String leadId FK "nullable"
  }
  AgentRun {
    String id PK
    String leadId FK
    BigInt crmEventId FK "nullable"
    String workflowId
    Int workflowVersion
    AgentRunMode mode
    String proposalRunId UK
    String resumeRunId UK "nullable"
    String inputHash
    String status
    Json output "nullable"
    TriageDisposition proposedDisposition "nullable"
    Float confidence "nullable"
    Decimal costUsd "nullable"
    Int latencyMs "nullable"
    Json error "nullable"
    DateTime startedAt "nullable"
    DateTime completedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  Approval {
    String id PK
    String agentRunId FK, UK
    String simContextId
    Json diff
    ApprovalDecision decision "nullable"
    String approver "nullable"
    String comment "nullable"
    DateTime decidedAt "nullable"
    DateTime resumedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  EvalCase {
    String id PK
    String key UK
    EvalSplit split
    String category
    Json snapshot
    Json expected
    String contentHash
    String promotedFromApprovalId FK, UK "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  EvalRun {
    String id PK
    String workflowId
    Int workflowVersion
    EvalSplit split
    String model "nullable"
    String sourceHash
    String status
    Json summary "nullable"
    String reportPath "nullable"
    DateTime startedAt
    DateTime completedAt "nullable"
  }
  EvalResult {
    String id PK
    String evalRunId FK
    String evalCaseId FK
    String simRunId UK
    String status
    Json output "nullable"
    Json scores
    Int latencyMs "nullable"
    Decimal costUsd "nullable"
    DateTime createdAt
  }
  SalesforceChangeEvent {
    BigInt id PK
    String dedupeKey UK
    String orgId
    String entityName
    String recordId
    String changeType
    String changeOrigin "nullable"
    String transactionKey
    Int sequenceNumber
    DateTime commitTimestamp
    BigInt commitNumber "nullable"
    String commitUser "nullable"
    String[] changedFields
    String[] nulledFields
    Json fields
    Bytes replayId
    DateTime receivedAt
    String leadId FK "nullable"
    String outcome "nullable"
    String mappingVersion "nullable"
    DateTime processedAt "nullable"
    String conversionEventId FK "nullable"
    String rereadStatus "nullable"
    DateTime rereadAt "nullable"
    Json rereadResult "nullable"
  }
  SalesforceRecordLink {
    String orgId
    String recordId
    String entityName
    String leadId FK
    String matchedBy
    DateTime createdAt
  }
  SalesforceReplayCursor {
    String orgId
    String topic
    Bytes replayId "nullable"
    DateTime refusedAt "nullable"
    DateTime updatedAt
  }
  AttributionSession {
    String id PK
    String siteId FK
    DateTime firstSeenAt
    DateTime lastSeenAt
    String landingUrl "nullable"
    String referrer "nullable"
    String gclid "nullable"
    String gbraid "nullable"
    String wbraid "nullable"
    String fbclid "nullable"
    String fbc "nullable"
    String fbp "nullable"
    String utmSource "nullable"
    String utmMedium "nullable"
    String utmCampaign "nullable"
    String utmTerm "nullable"
    String utmContent "nullable"
    String userAgent "nullable"
    DateTime piiPurgedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  ConsentRecord {
    BigInt id PK
    String sessionId "nullable"
    String leadId FK "nullable"
    ConsentState adStorage
    ConsentState analyticsStorage
    ConsentState adUserData
    ConsentState adPersonalization
    Boolean gpc
    String bannerVersion "nullable"
    String regionRule "nullable"
    String source
    DateTime recordedAt
    DateTime createdAt
  }
  Identifier {
    BigInt id PK
    String leadId FK
    IdentifierType type
    AdDestination normalizedFor
    String sha256
    DateTime createdAt
  }
  ConversionEvent {
    String id PK
    String leadId FK
    String eventId UK
    ConversionAction action
    String occurrenceKey
    ConversionTier tier
    ConversionRecorder recordedBy
    BigInt crmEventId FK "nullable"
    DateTime eventTime
    DateTime clickAt "nullable"
    Decimal value "nullable"
    String currency "nullable"
    Json routingDecision
    String ruleVersion
    DateTime createdAt
  }
  DeliveryAttempt {
    BigInt id PK
    String conversionEventId FK
    AdDestination destination
    Int attemptNumber
    DeliveryMode mode
    Json requestRedacted
    Json response "nullable"
    Int httpStatus "nullable"
    DeliveryState status
    String errorClass "nullable"
    String platformRequestId "nullable"
    DateTime startedAt
    DateTime finishedAt
    DateTime createdAt
  }
  DeliveryStatus {
    String conversionEventId FK
    AdDestination destination
    DeliveryState state
    String reason "nullable"
    String ruleVersion "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  DeliveryCheck {
    BigInt id PK
    String conversionEventId FK
    AdDestination destination
    String platformRequestId
    Int checkNumber
    Int httpStatus "nullable"
    String requestStatus "nullable"
    DeliveryState state
    Json response "nullable"
    DateTime checkedAt
    DateTime createdAt
  }
  CorrectionBatch {
    String id PK
    AdDestination destination
    CorrectionPath path
    String ruleVersion
    ApprovalDecision decision "nullable"
    String approver "nullable"
    DateTime decidedAt "nullable"
    String filePath "nullable"
    DateTime submittedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  CorrectionItem {
    String id PK
    String batchId FK
    String conversionEventId FK
    CorrectionKind kind
    String reason
    Decimal restatedValue "nullable"
    String currency "nullable"
    String status
    Json result "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  ReconciliationRun {
    String id PK
    DateTime clickDateFrom
    DateTime clickDateTo
    String timeZone
    String ruleVersion
    String status
    Int unexplainedGap "nullable"
    DateTime startedAt
    DateTime completedAt "nullable"
  }
  ReconciliationRow {
    BigInt id PK
    String runId FK
    DateTime clickDate
    String action
    String destination
    String hop
    ReconciliationBucket bucket
    String reason
    String ruleVersion "nullable"
    Int count
    Boolean immature
  }
  Site |o--o{ Lead : "siteId"
  Lead |o--o{ CrmEvent : "leadId"
  Lead ||--o{ AgentRun : "leadId"
  CrmEvent |o--o{ AgentRun : "crmEventId"
  AgentRun ||--o| Approval : "agentRunId"
  Approval |o--o| EvalCase : "promotedFromApprovalId"
  EvalRun ||--o{ EvalResult : "evalRunId"
  EvalCase ||--o{ EvalResult : "evalCaseId"
  Lead |o--o{ SalesforceChangeEvent : "leadId"
  ConversionEvent |o--o{ SalesforceChangeEvent : "conversionEventId"
  Lead ||--o{ SalesforceRecordLink : "leadId"
  Site ||--o{ AttributionSession : "siteId"
  Lead |o--o{ ConsentRecord : "leadId"
  Lead ||--o{ Identifier : "leadId"
  Lead ||--o{ ConversionEvent : "leadId"
  CrmEvent |o--o{ ConversionEvent : "crmEventId"
  ConversionEvent ||--o{ DeliveryAttempt : "conversionEventId"
  ConversionEvent ||--o{ DeliveryStatus : "conversionEventId"
  ConversionEvent ||--o{ DeliveryCheck : "conversionEventId"
  CorrectionBatch ||--o{ CorrectionItem : "batchId"
  ConversionEvent ||--o{ CorrectionItem : "conversionEventId"
  ReconciliationRun ||--o{ ReconciliationRow : "runId"
```

Enums:

- `Vertical`: `b2b_saas` · `rehab` · `clinic` · `local_services`
- `TriageDisposition`: `qualified` · `nurture` · `spam` · `duplicate` · `needs_review`
- `LeadSource`: `web_form` · `hubspot_direct`
- `AgentRunMode`: `shadow` · `propose`
- `ApprovalDecision`: `approved` · `rejected`
- `EvalSplit`: `dev` · `test`
- `AdDestination`: `google` · `meta`
- `ConsentState`: `granted` · `denied` · `unspecified`
- `IdentifierType`: `email` · `phone`
- `ConversionAction`: `lead` · `call` · `mql` · `qualified_call` · `sql_accepted` · `verified` · `showed` · `closed_won` · `admit`
- `ConversionTier`: `primary` · `secondary`
- `ConversionRecorder`: `website` · `call_tracking` · `agent_approved` · `person` · `simulated_sales` · `simulated_triage`
- `DeliveryState`: `accepted` · `partial` · `rejected` · `not_sent_policy` · `duplicate` · `pending` · `unknown`
- `DeliveryMode`: `validate_only` · `test_event` · `ingest`
- `CorrectionPath`: `data_manager` · `ui_file` · `not_correctable`
- `CorrectionKind`: `retract` · `restate`
- `ReconciliationBucket`: `passed` · `excluded_by_policy` · `lost_or_pending`
<!-- erd:end -->

## Run it locally

```sh
pnpm install
cp .env.example .env
pnpm db:up            # Postgres on localhost:5433
pnpm db:generate
pnpm check            # lint, type-check, tests
pnpm --filter @repo/web dev   # http://localhost:3100
```

Decisions are recorded in [`docs/adr/`](docs/adr/).

## Load test: 50,000 conversions, mock platforms

`pnpm scenario load --events 50000 --seed 1` on a laptop with local Postgres. HubSpot, Meta and Google are
**mock servers** with injected rate limits, errors and timeouts, so none of this says anything about those
platforms. Two runs, 2026-12-01 ([full results](docs/evidence/phase-14/load.md)):

| Measure                                                    | Run 1  | Run 2  |
| ---------------------------------------------------------- | ------ | ------ |
| Conversion events (to two destinations)                    | 49,941 | 49,949 |
| Visits and forms intake, per second                        | 549    | 616    |
| Worker jobs per second: contacts and website leads         | 224    | 298    |
| Worker jobs per second: stage conversions, sends, polls    | 83     | 101    |
| Dead-lettered jobs (all injected unfixable HubSpot errors) | 31     | 66     |
| Rows with two accepted sends                               | 0      | 0      |
| Database after the run                                     | 371 MB | 373 MB |

The first run made the reconciliation fail on a database parameter limit; fixed, it takes about 5 s and 1.1 GB
with an unexplained gap of 0. A real HubSpot limit would make the same backfill take hours.
[Retention](docs/adr/0015-retention.md) keeps visits and queue jobs bounded; the ledger still grows by about
72 MB per 10,000 leads.

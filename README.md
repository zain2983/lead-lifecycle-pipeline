# lead-lifecycle-pipeline

A synthetic ad click becomes a lead. An AI triage workflow, running on self-hosted
[Sim](https://github.com/simstudioai/sim), proposes a disposition with evidence for every field, and a person approves
it before anything is written to the CRM (HubSpot). Sales outcomes recorded in the CRM become conversion events,
consent-aware and with one stable ID each, and a daily reconciliation accounts for every record at every hop.

**Four destinations are built.** Google (Data Manager API) and Meta (Conversions API) have test-level checks (Google
validates a request before ingesting it; every Meta request carries a test event code). Meta has accepted test events,
the deployed pipeline's own among them. Google's checks have run only against in-process fakes. Microsoft and TikTok are
offline only: golden payloads, no account ([evidence](docs/evidence/phase-16/more-destinations.md)). Nothing has reached
Google, Microsoft or TikTok. [What Meta answered](docs/evidence/live-2026-12/README.md).

All data is synthetic: test level, synthetic clicks, no ad spend, a simulated customer.

![A demo site and its consent banner, a generated test lead, then the public status page](docs/images/end-to-end.gif)

## In 60 seconds

| Question                                  | Answer                                                                                                                   | Proof                                                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does every record get accounted for?      | 153 simulated leads, 274 conversions × Google and Meta, one month: unexplained gap 0, against fakes                      | [report](docs/evidence/phase-13/01-seeded-month.md)                                                                                                                                                                            |
| What happens when tracking breaks?        | Seven broken installs, each shown losing data and then fixed, in a browser                                               | [Phase 9](docs/evidence/phase-9/README.md)                                                                                                                                                                                     |
| Can a bad agent version ship?             | On 30 held-out cases version 2 passed 30/30; a deliberately worse version 3 passed 20/30 and the gate blocked it         | [Phase 6](docs/evidence/phase-6/README.md), [limits](docs/case-studies/agent/eval-write-up.md#what-the-numbers-dont-show)                                                                                                      |
| Can it block a change that did no harm?   | Yes: version 5, a quote check that removed nothing, scored 28/30 because the model answered two inputs differently       | [version 5](docs/evidence/v5/README.md)                                                                                                                                                                                        |
| What did it do about that?                | Three held-out runs a side: version 6 passed 30/30 on the majority, version 2 29/30; the check removed nothing           | [version 6](docs/evidence/v6/README.md)                                                                                                                                                                                        |
| Does it stop a reply repeating a secret?  | Version 7 adds a code check for repeated secrets: 30/30 on the majority, version 6 29/30; it fired on none               | [version 7](docs/evidence/lead-v7/README.md)                                                                                                                                                                                   |
| Does it run against real systems?         | HubSpot test accounts (webhooks, OAuth, deletion); approved triage writes on versions 1, 2, 6 and 7, decided by a script | [live webhooks](docs/evidence/spike-c/live/README.md), [v1](docs/evidence/phase-5/README.md), [v2](docs/evidence/sim-v2-live/README.md), [v6](docs/evidence/sim-v6-live/README.md), [v7](docs/evidence/lead-v7-live/README.md) |
| Does the agent pattern carry over?        | IT ticket triage on the same harness and gate: 29/30 dev, 45/45 held-out runs of 15 cases; a fake helpdesk               | [ticket triage](docs/evidence/ticket-triage/README.md)                                                                                                                                                                         |
| Is the second agent finished?             | Approvals serve both (tests only); ticket version 4 is running: passed the gate, no secret repeated on the harder split  | [ticket v4](docs/evidence/ticket-v4/README.md), [v2](docs/evidence/ticket-v2/README.md), [packaging](docs/evidence/agent-packaging/README.md)                                                                                  |
| Has an ad platform accepted a conversion? | Meta, test events only. Nothing has reached Google, Microsoft or TikTok                                                  | [live checks](docs/evidence/live-2026-12/README.md), [QA verdict](docs/qa/launch-readiness.md)                                                                                                                                 |

Hosted demo: <https://lead-lifecycle-pipeline.vercel.app>. It can't call the triage agent. Its lead form takes made-up details behind a
bot check (Turnstile), and its booking page is on a second domain, <https://lead-lifecycle-pipeline-booking.vercel.app>.
Queued sends wait for a sweep on GitHub Actions. Its own schedule asks for every 10 minutes and ran a median 7 hours
apart (longest 21.5 hours) from 29 November to 8 December. A database job that asks for a run every 10 minutes is built
but works only once its token is added ([ADR 0024](docs/adr/0024-sweep-dispatch.md)). Run it locally to try the whole
demo.

## Start here

**Reviewing the conversion tracking:**

1. [Evidence from each phase](docs/evidence/), each saying how it was produced
2. [A reconciliation report](docs/evidence/phase-13/01-seeded-month.md): every record, hop by hop
3. [A record trace](docs/evidence/phase-13/02-trace.md): ten records, seven checks each
4. [The QA write-up](docs/qa/launch-readiness.md): should anyone spend on ads yet?
5. [The measurement plan](docs/measurement-plan.md): which action each platform should bid on, with the
   [check against the ledger](docs/evidence/measurement/)
6. [One sale as one trace](docs/evidence/otel/README.md): 35 spans in a local Jaeger, nothing exported
7. [Recorded HubSpot payloads](packages/crm-hubspot/fixtures/recorded/README.md): real webhook and API answers from the
   demo test account, and a test that fails when the hand-written fixtures drift from them

**Reviewing the agent:**

1. [`sim/lead-triage/`](sim/lead-triage/): the workflow as code ([how it runs](sim/README.md))
2. [The eval report for the running version, 7](evals/reports/2026-12-02-v7.md),
   [version 7 against 6](evals/reports/compare-v7-v6.md), [version 2 against 6](evals/reports/compare-v2-v6.md) and
   [version 2 against 3](evals/reports/compare-v2-v3.md)
3. [Ticket triage, version 3 and the harder split](docs/evidence/ticket-v3/README.md): version 3 passed the held-out
   gate but was blocked. The first `test-2` run (20 harder cases, [`evals/README.md`](evals/README.md)) found a planted
   secret split over two lines in one of 60 answers. [Version 4](docs/evidence/ticket-v4/README.md) catches it and runs
4. [An upstream pull request to Sim](https://github.com/simstudioai/sim/pull/10775): a HubSpot upsert-contacts
   operation, opened and not merged

Case studies: [the triage agent](docs/case-studies/agent/eval-write-up.md) and
[the conversions](docs/case-studies/conversions/README.md), also pages in the app (`/case-studies/agent`,
`/case-studies/conversions`).

> ### Honest limits
>
> - **Synthetic everything.** Invented businesses and people, synthetic click IDs, no ad spend, no ad campaign.
> - **Only Meta has answered, and only to test events** ([live checks](docs/evidence/live-2026-12/README.md)). There is
>   no answer from Google, Microsoft or TikTok: their clients are tested against in-process fakes, and what a fake
>   answers is not a platform response. Microsoft and TikTok have no account. Corrections are never uploaded or sent.
> - **The agent is local.** It runs on self-hosted Sim on one machine.
> - **The quote check is narrow.** The running version 7 drops a fact whose quote isn't in the lead. It doesn't check
>   that the words support the value, and no live model answer has yet given it anything to drop.
> - **The evals share one blind spot.** One author wrote the cases, labels and prompts: an AI coding agent directed by
>   the project's author. One held-out case gets different answers from run to run; three runs a side narrow that
>   noise and don't remove it. Versions 2, 6 and 7 each have one live check, one approved write and one rejection, both
>   decided by a script with no person reviewing, from trigger events a script built.
> - **Tags and alerts.** On the hosted demo, Tag Manager loads on the non-sensitive sites and its Meta Pixel `Lead` has
>   fired; the GA4 tags have not been checked. The Slack and Better Stack alerts are not connected. **Sentry** receives
>   the web app's errors and the sweeper's check-ins ([ADR 0023](docs/adr/0023-sentry.md); no Session Replay).
> - **Ad blockers cost both halves.** In one browser profile, uBlock Origin Lite and a second blocker replaced Tag Manager
>   with a stub and removed `fbclid` from the address before the page read it. No Pixel fires, and with no click ID the
>   server event is withheld too (`no_click_id`). The form still works, and the lead, its consent answer and the CRM
>   write are still recorded.
> - **Other platforms.**
>   Salesforce is built offline with no live client, and GoHighLevel and [Typeform](docs/typeform.md) offline with
>   no account.
> - **A change HubSpot never delivers is invisible to the reconciliation.** A stage change that never arrives as a
>   webhook leaves no row, so "unexplained gap = 0" cannot see it; `ops backfill` finds such changes when it is run.
> - **Local only:** traces go to a Jaeger on this machine and nowhere else, and the load run above used mock servers.
> - **Not done:** the timed QA drills, and a read of the QA write-up by someone who isn't an engineer.

## Screenshots

Taken by Playwright from the app on a local database holding simulated traffic
([`screenshots.ts`](apps/web/scripts/screenshots.ts)).

|                                                                                                        |                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| ![A demo site with its consent banner](docs/images/demo-site-consent.png) Demo site and consent banner | ![The form after a generated test lead was recorded](docs/images/form-submission.png) A submitted test lead                        |
| ![The public status page: counts only](docs/images/status.png) Public status: counts only              | ![The top of a reconciliation report](docs/images/reconciliation-report.png) A reconciliation report (the Markdown file, rendered) |
| ![The triage agent case study page](docs/images/case-study-agent.png) Case study: the agent            | ![The conversions case study page](docs/images/case-study-conversions.png) Case study: conversions                                 |

## Run it locally

Needs Node 22.12 or later, pnpm 11 (`corepack enable`), Docker, and an internet connection for the bot-check widget.
No account or key: `.env.example` carries Cloudflare's public Turnstile test keys, and HubSpot, Sim and the ad
platforms stay unconnected.

```sh
git clone https://github.com/zain2983/lead-lifecycle-pipeline.git && cd lead-lifecycle-pipeline
pnpm install && cp .env.example .env
pnpm setup:local      # docker compose up (Postgres on localhost:5433), Prisma and pg-boss migrations
pnpm demo:seed        # 14 days of simulated traffic and one reconciliation (about a minute)
pnpm dev              # the web app: http://localhost:3100
```

Open `/` for the overview, `/sites/saas` and press **Generate a test lead**, then `/status`. The operator console
(`/console/approvals`) needs `ADMIN_PASSCODE` (16 characters or more) in `.env`.

`pnpm dev` starts the web app only, so jobs from the form wait in the queue. The workers need HubSpot app credentials
(`pnpm --filter @repo/worker start:conversions`), and the full worker also needs [Sim](sim/README.md)
(`pnpm --filter @repo/worker start`). To run the web app, migrations and the conversions worker in containers instead,
see the `conversions` profile in [`infra/docker-compose.yml`](infra/docker-compose.yml).

Checks: `pnpm check` (secrets, lint, type-check, tests) and `pnpm e2e` (browser tests; install Chromium once with
`pnpm --filter @repo/web exec playwright install chromium`).

## Scale

`pnpm scenario load --events 50000 --seed 1` on a laptop with local Postgres. HubSpot, Meta and Google are
**mock servers** with injected rate limits, errors and timeouts, so none of this says anything about those
platforms. Two runs, 2026-12-01, on the code before routing-2 and recon-2 were merged in
([full results](docs/evidence/phase-14/load.md)):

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

## How it was built

AI coding agents wrote the code, directed by the author.
Decisions are recorded in [`docs/adr/`](docs/adr/); the security model is in
[`docs/security/threat-model.md`](docs/security/threat-model.md) and the local security pass in
[`docs/evidence/phase-14/security.md`](docs/evidence/phase-14/security.md) (not checked on the deployed site). A second
review after PR #44 ([QA pass 2](docs/security/threat-model.md#qa-pass-2-2026-12-01), PR #47) fixed a disposition written
without a matching approval, two dependency advisories and unbounded request bodies; CI now fails on new high or
critical advisories.

## Layout

```
apps/web        Next.js: overview, demo sites, public status, API routes, operator console, case studies (port 3100)
apps/worker     local worker and operations CLIs
packages/*      core, db (Prisma 7), queue (pg-boss), crm-hubspot, crm-salesforce, crm-gohighlevel, agent-runtime
                (Sim v2 API client), synthetic, capture, identity, destinations/*, corrections, reconciliation
sim/            the lead and ticket triage workflows as code (Sim CLI source directories), and ticket versions 2, 3 (blocked) and 4 (running)
evals/          labelled cases, deterministic scorers, recordings, reports and the version gate (evals/README.md)
infra/          local Postgres; self-hosted Sim
integrations/   HubSpot app configuration; a Tag Manager container (hand-written, imported once)
docs/           ADRs, evidence from real platforms and local runs, case studies, QA and security write-ups
```

## Data model

Postgres through Prisma 7 ([`packages/db/prisma/schema.prisma`](packages/db/prisma/schema.prisma)). It holds the
leads and triage runs, and the conversion side: attribution sessions, consent, identifiers, conversion events,
deliveries, corrections and reconciliation. pg-boss keeps its own tables in the `pgboss` schema, outside Prisma. A few
rules live in the migrations as CHECK constraints and triggers: reserved-domain emails only; a timed-out run or send
is `unknown`; a decision always has an approver and a time; an agent-approved event is never primary; consent records
and delivery attempts are append-only; purging a lead deletes its hashed identifiers; and an agent run belongs to
a lead or to a helpdesk ticket, never both.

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
  TypeformResponse {
    BigInt id PK
    String formId
    String token
    String deliveryEventId
    String leadId FK
    Json payload "nullable"
    DateTime receivedAt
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
  TicketSubject {
    String id PK
    String externalId UK
    String ref UK
    DateTime receivedAt
    DateTime piiPurgedAt "nullable"
    DateTime createdAt
    DateTime updatedAt
  }
  AgentRun {
    String id PK
    AgentSubject subjectType
    String leadId FK "nullable"
    String ticketId FK "nullable"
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
  GoHighLevelEvent {
    BigInt id PK
    String dedupeKey UK
    String locationId
    String webhookId
    String eventType
    String objectId
    String contactId "nullable"
    String pipelineId "nullable"
    String pipelineStageId "nullable"
    String status "nullable"
    Float monetaryValue "nullable"
    DateTime occurredAt
    DateTime receivedAt
    String leadId FK "nullable"
    String outcome "nullable"
    String mappingVersion "nullable"
    DateTime processedAt "nullable"
    String conversionEventId FK "nullable"
  }
  GoHighLevelContactLink {
    String locationId
    String contactId
    String leadId FK
    String matchedBy
    DateTime createdAt
  }
  GoHighLevelOwnWrite {
    BigInt id PK
    String locationId
    String opportunityId
    String field
    String value
    DateTime writtenAt
  }
  GoHighLevelOAuthToken {
    String locationId PK
    String companyId "nullable"
    Bytes refreshTokenCiphertext
    Bytes refreshTokenIv
    Bytes refreshTokenAuthTag
    String[] scopes
    DateTime accessTokenExpiresAt "nullable"
    DateTime lastRefreshedAt "nullable"
    Json lastRefreshError "nullable"
    DateTime lastRefreshErrorAt "nullable"
    DateTime createdAt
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
    String msclkid "nullable"
    String ttclid "nullable"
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
    Json crmClicks "nullable"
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
  Lead ||--o{ TypeformResponse : "leadId"
  Lead |o--o{ CrmEvent : "leadId"
  Lead |o--o{ AgentRun : "leadId"
  TicketSubject |o--o{ AgentRun : "ticketId"
  CrmEvent |o--o{ AgentRun : "crmEventId"
  AgentRun ||--o| Approval : "agentRunId"
  Approval |o--o| EvalCase : "promotedFromApprovalId"
  EvalRun ||--o{ EvalResult : "evalRunId"
  EvalCase ||--o{ EvalResult : "evalCaseId"
  Lead |o--o{ SalesforceChangeEvent : "leadId"
  ConversionEvent |o--o{ SalesforceChangeEvent : "conversionEventId"
  Lead ||--o{ SalesforceRecordLink : "leadId"
  Lead |o--o{ GoHighLevelEvent : "leadId"
  ConversionEvent |o--o{ GoHighLevelEvent : "conversionEventId"
  Lead ||--o{ GoHighLevelContactLink : "leadId"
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
- `AgentSubject`: `lead` · `ticket`
- `EvalSplit`: `dev` · `test` · `test_2`
- `AdDestination`: `google` · `meta` · `microsoft` · `tiktok`
- `ConsentState`: `granted` · `denied` · `unspecified`
- `IdentifierType`: `email` · `phone`
- `ConversionAction`: `lead` · `call` · `mql` · `qualified_call` · `sql_accepted` · `verified` · `showed` · `closed_won` · `admit`
- `ConversionTier`: `primary` · `secondary`
- `ConversionRecorder`: `website` · `call_tracking` · `agent_approved` · `person` · `simulated_sales` · `simulated_triage`
- `DeliveryState`: `accepted` · `partial` · `rejected` · `not_sent_policy` · `duplicate` · `pending` · `unknown`
- `DeliveryMode`: `validate_only` · `test_event` · `ingest`
- `CorrectionPath`: `data_manager` · `ui_file` · `not_correctable` · `microsoft_api`
- `CorrectionKind`: `retract` · `restate`
- `ReconciliationBucket`: `passed` · `excluded_by_policy` · `lost_or_pending`
<!-- erd:end -->

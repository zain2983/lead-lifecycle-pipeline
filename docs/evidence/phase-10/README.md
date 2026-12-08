# Phase 10: conversion delivery

- **Date:** 2026-11-30. **Branch:** `phase/10`. **Machine:** macOS, local Node, Postgres 17 in `llp-postgres-1`,
  database `phase10` on `localhost:5433`.
- **No request was made to Meta or to Google's APIs.** The ad accounts don't exist yet. Every send, status check and
  error below came from an **in-process fake**, and is not a platform response. Outside traffic: public
  documentation pages, the npm registry (the compose image), and **reads** from the `demo` HubSpot test account.
- **Result:** the routing, both clients, the ledger, the queue handlers and the sales simulator are built and tested
  against fakes. PLAN's "done when" (a deduplicated Meta pair, a Data Manager ingest and its status) is **not met**:
  it is [Blocked on Zain](#blocked-on-zain).
- **Since:** Meta has accepted test events and shown a deduplicated pair ([live checks](../live-2026-12/README.md)).
  The sales simulator [ran live](#sales-simulator-live-8-december): `showed` and `closed_won` went from a HubSpot stage
  change to Meta, accepted as test events. Google is not run.

## What is built

| PLAN | What                                                                                                         | Where                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 10.1 | `routing-1` as a pure function with one reason per withheld event; stage changes enqueue to both queues      | `packages/core/src/routing.ts`, `queue`                                      |
| 10.2 | Meta CAPI `v27.0`, `test_event_code` on every request, website and CRM payloads, sensitive mode, LDU, a fake | `packages/destinations/meta-capi`                                            |
| 10.3 | Data Manager `events:ingest` (no `userData`), local validation, `validateOnly` then ingest, polling, a fake  | `packages/destinations/google-datamanager`                                   |
| 10.6 | Ledger: append-only attempts and status checks, one current state per event and destination                  | `packages/destinations/delivery`, migration `20261130090000_delivery_checks` |
| 10.5 | `pnpm scenario sales`                                                                                        | `apps/worker/src/scenario`, `packages/synthetic/src/sales.ts`                |
| 10.7 | `docker compose --profile conversions`                                                                       | `infra/`                                                                     |

A deal webhook carries only a deal ID. The job is **keyed by the deal** (`portal:deal:<id>`) at intake, and the worker
reads the deal and resolves its contact. A deal with no contact, or several, records nothing.

## Proven offline

| File                            | What it shows                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `03-tests-routing.txt`          | Every rule of ADR 0005, the order of reasons, neutral names and values                                                          |
| `04-tests-meta.txt`             | Golden payloads; the sensitive site sends `fbc` alone; timeout → `unknown`; the fake's invalid request                          |
| `05-tests-google.txt`           | Golden request; one bad event fails the batch; the ingest rule; SUCCESS, PARTIAL_SUCCESS, FAILED, too recent; the poll schedule |
| `06-tests-delivery.txt`         | Real Postgres and pg-boss: one stage change → one event → both fakes; never resent; unknown and retry; 24 h poll limit; privacy |
| `07-tests-simulator-wiring.txt` | The simulator against the fake HubSpot (two keys, forward only, a 403 shown as it came); wiring                                 |

```sh
pnpm install && pnpm db:generate && pnpm db:deploy
pnpm --filter @repo/core exec vitest run routing --reporter=verbose
pnpm --filter @repo/dest-meta-capi exec vitest run --reporter=verbose
pnpm --filter @repo/dest-google-datamanager exec vitest run --reporter=verbose
pnpm --filter @repo/delivery exec vitest run --reporter=verbose
pnpm --filter @repo/worker exec vitest run sales conversions --reporter=verbose
```

Local paths are shortened to `<repo>`.

## Sales simulator on HubSpot: reads only

`01-sales-dry-run.txt` is a **dry run against the real `demo` account** (reads only): it found the 20 seeded contacts
and planned five. **The live run with writes was not done**: the session's permission check refused it, and it was not
retried another way. See B below.

`02-sales-dry-run-pipeline.txt` (2026-12-03) is the same dry run after the deal-pipeline fix. A live run had been
refused by HubSpot with 400 "required properties missing: [pipeline]" (the deals guide says the default pipeline is
used; the account didn't), and the integration key turned out to have no deal scopes (403 `MISSING_SCOPES` on
`GET /crm/pipelines/2026-09/0-3`). The run now reads the account's deal pipelines, and its deals, with the
simulator's own key, and names the pipeline that has `appointmentscheduled` on each new deal.

## Sales simulator, live (8 December)

Times are UTC. `demo` test account, synthetic contacts only.

| File                                 | What it shows                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `09-sales-preconditions.txt`         | Key scopes, the pipeline ("Meeting showed" was already there), the install and the three source IDs |
| `10-sales-dry-runs-showed.txt`       | Dry runs without and with the showed stage ID, and what a follow-up run would write                 |
| `11-sales-live-run.txt`              | 3 deals created and moved to "Meeting showed" (6 writes, 0 failed); `sourceId`; the deal read       |
| `12-sales-chain-production.txt`      | 9 webhooks, 9 jobs, one sweep: every job skipped, 0 events, 0 sends                                 |
| `13-sales-chain-after-variables.txt` | The second run, variables set: 3 events, 2 accepted by Meta                                         |

### First run, variables unset

| Step                          | Result                                                         |
| ----------------------------- | -------------------------------------------------------------- |
| HubSpot change → webhook      | **Works.** 6 deal and 3 contact changes arrived within seconds |
| Webhook → `conversion-record` | **Works.** 9 jobs, all completed                               |
| Job → conversion event        | **None.** All 9 `skipped`, `no rule for this change`           |
| Event → routing → Meta        | **Not reached.** 0 decisions, 0 attempts from this run         |

- Of the 9 changes, 3 are moves to "Meeting showed". Production has no `HUBSPOT_SHOWED_STAGE_IDS`, so no rule knows
  that stage. It has no `HUBSPOT_SALES_SIM_SOURCE_IDS` either, so the simulator's change would not count with the stage
  set alone. The other 6 (new deals, and HubSpot's own move to `opportunity`) have no rule by design.
- No `sql_accepted` step: these contacts were already moved to SQL on 3 December.
- `--limit 3`, not 5: four contacts had a step due. `s42-demo-15`, the only one on a non-sensitive site with a Meta
  click ID, was left unmoved so that it can show the send once the variables are set.
- The three skipped showed changes are not retried by setting the variables: their jobs are completed.

### After the variables were set

The three variables were then set on the GitHub `production` environment, the simulator run again
(`--days 60 --limit 4`: 4 writes, to `s42-demo-11` and `s42-demo-15`) and the sweeper dispatched once.
`13-sales-chain-after-variables.txt` has the output.

| Step                     | Result                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------- |
| HubSpot change → webhook | 6 webhooks                                                                             |
| Job → conversion event   | 3 events, `simulated_sales`: `admit`, `showed`, `closed_won`; 3 changes have no rule   |
| Meta                     | `showed` and `closed_won` **accepted** (HTTP 200, `events_received: 1`, test events)   |
| Meta, `admit`            | Withheld, `no_own_click_id`                                                            |
| Google                   | `admit` waiting for credentials; `showed` and `closed_won` withheld, `no_own_click_id` |
| Microsoft, TikTok        | Not configured                                                                         |

**Meta also warned, on both sends,** that the test event code matches no active Test Events session for this dataset
and action source: the events were received but will not appear in Test Events. So the proof is Meta's API answer, not
a Test Events screen. The stored answer of `s42-demo-15`'s `mql` send of 5 December carries the same warning.

## Compose profile

`08-compose.txt` is the profile starting on its own project and ports, with **placeholder HubSpot app credentials**, so
that it shows start-up only: migrations, the web app and the conversions worker, with both destinations waiting for
credentials. No event was sent through it.

## Not proven

- Anything Google does: acceptance, error texts, processing reasons, the shape of a `validateOnly` answer. For Meta,
  what happens to a sales-stage event after the API accepts it.
- `sql_accepted` from a sales change in production (the contacts were moved to SQL before the variables were set), and
  the sales events in Meta's Test Events screen. (The deal read with associations, deal webhooks and their `sourceId`
  were [seen live](#sales-simulator-live-8-december).)
- A website `lead`: the payload and routing exist, but nothing creates that event before Phase 9.

## Blocked on Zain

### A. Accounts

ACCOUNTS.md §6–7, as listed in [Phase 8](../phase-8/README.md#blocked-on-zain) (Cloud project with the Data Manager
API, OAuth refresh token, manager and empty client account in USD with `UPLOAD_CLICKS` actions; a demo-only Meta
dataset, token and test event code). Run Spike D first; it may change rule R3.

For the pipeline, create the conversion actions it will name (at least `synthetic_mql` and `synthetic_sql_accepted`),
set them secondary, and wait 6 hours.

### B. HubSpot, `demo` account

**Done (8 December):** see [the live run](#sales-simulator-live-8-december). The steps are kept for a new account.

1. Create a **second service key** used only by the sales simulator, with contacts read/write, deals read/write and
   contact schema read. Put it in `.env` as `HUBSPOT_SALES_SIM_KEY_DEMO`. The existing demo key also needs
   `crm.objects.deals.read` and `crm.schemas.contacts.write` if it lacks them.
2. Add a deal stage **Meeting showed** to the default pipeline; set `HUBSPOT_SHOWED_STAGE_IDS=248175909:<stage id>`.
3. Run the simulator (it writes to at most five synthetic contacts):

   ```sh
   pnpm scenario sales --days 14 --simulate-triage --limit 5 --dry-run
   pnpm scenario sales --days 14 --simulate-triage --limit 5
   ```

   Save the output here, redacted. Its `history` lines print the `sourceId` of the simulator's writes: set
   `HUBSPOT_SALES_SIM_SOURCE_IDS=248175909:<that id>`, and list the seed and sync keys' IDs in
   `HUBSPOT_INTEGRATION_SOURCE_IDS`. Check the same ID arrives in the **webhook's** `sourceId`, for a contact and a
   deal change. Stages only move forward, so a lead moved before the ID was set can't be moved again: run with more
   days or a higher limit for fresh ones.

### C. Meta: the browser + server pair

```sh
pnpm exec tsx docs/evidence/phase-10/live/meta.ts pair      # then follow its three printed steps
pnpm exec tsx docs/evidence/phase-10/live/meta.ts invalid   # one invalid lead_id: save the rejection
```

Save both outputs, and a screenshot of Test events showing the browser and server `Lead` **deduplicated** (cover the
account name and IDs). Run `pair` with the test events tab open.

**Done 3–5 Dec 2026:** see `../live-2026-12/`. Test events won't open the `localhost` page `pair` prints, so the
browser half came from the live demo site through the published Tag Manager container, and the server half was sent
with the same event ID.

### D. Google: `validateOnly`, ingest, status

At least 6 hours after the conversion actions were created:

```sh
pnpm exec tsx docs/evidence/phase-10/live/google.ts validate
pnpm exec tsx docs/evidence/phase-10/live/google.ts ingest
pnpm exec tsx docs/evidence/phase-10/live/google.ts status <requestId>   # from ~30 min, up to 24 h
```

List the ingest in this folder (date, `requestId`, `transactionId`, consent, final status), as ADR 0004 requires.

**Not run.** The Google Ads client account asks for billing details before it opens, and this project adds billing
to no account. Google stays tested against stand-ins (`05-tests-google.txt`).

### E. One lead through the pipeline into the ledger

With C and D's variables, the HubSpot app installed into `demo`, and B done:

```sh
pnpm dev                                       # web, behind the quick tunnel HubSpot calls
pnpm --filter @repo/worker start:conversions
```

Move one synthetic lead to SQL (the simulator, or by hand in HubSpot), then:

```sh
docker exec llp-postgres-1 psql -U app -d <database> -c "
  select e.action, e.recorded_by, a.destination, a.mode, a.status, a.http_status, a.platform_request_id
  from conversion_event e join delivery_attempt a on a.conversion_event_id = e.id order by a.id;
  select destination, state, reason from delivery_status order by updated_at;
  select platform_request_id, check_number, request_status, state from delivery_check order by id;"
```

A synthetic `gclid` matches no click: record the processing reason Google gives, verbatim.

For the sweeper on GitHub Actions, add the secrets and variables named in `.github/workflows/sweeper.yml`.

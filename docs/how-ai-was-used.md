# How AI was used in this build

AI coding agents (Claude Code, with Claude Opus, Sonnet and Haiku models) wrote this repository, directed by the
author. The `Co-Authored-By` lines on the commits name the model.

## Who did what

| Work                                                                                      | Done by                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direction: what to build, the agent runtime, which platforms, the $0 limit, when to pause | the author                                                                                                                                                                                               |
| Accounts, credentials, sign-ins, and approving the HubSpot app install                    | the author (some CLI and dashboard steps by agents, when asked)                                                                                                                                          |
| Policy choices (consent, routing, retention, lead values)                                 | proposed by agents; accepted by the author or delegated to the coordinating agent                                                                                                                        |
| Code, tests, migrations, ADRs, evidence files, QA documents and case studies              | agents, one per task, each on its own branch and local database                                                                                                                                          |
| The eval cases, their labels and the prompts                                              | One author wrote the cases, labels and prompts: an AI coding agent directed by the project's author, which [limits what the scores show](case-studies/agent/eval-write-up.md#what-the-numbers-dont-show) |
| Synthetic data, simulated discovery and the simulated customer                            | agents                                                                                                                                                                                                   |

## How work was checked

1. **CI on every pull request** ([`ci.yml`](../.github/workflows/ci.yml)): a secrets check, lint, type-check,
   migrations and tests on a fresh Postgres, schema validation, and the browser tests (from
   [#23](https://github.com/zain2983/lead-lifecycle-pipeline/pull/23)).
   [`evals-replay.yml`](../.github/workflows/evals-replay.yml) fails when the triage workflow changes without a recorded
   eval run.
2. **Evidence** ([`docs/evidence/`](evidence/)): real output from the commands that were run, with a note saying how
   it was produced, what was not proven, and whether an answer came from a platform or a fake.
3. **Review before merge:** work happened on branches and reached `main` through pull requests. A coordinating agent
   session reviewed the task agents' phase branches before merging them.

**What this is not.** The reviewer was also an AI agent, and the repository holds no record of a person reviewing the
code line by line. The tests were mostly written by the agent that wrote the code under test, so they share its
assumptions. The cases below show both what that caught and what it missed.

## Where generated code was wrong

### Caught by a test, before merge

| What was wrong                                                                                                                                                    | What caught it                                                                                                                                                                  | Where                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A send whose process was killed could later be recorded `not_sent_policy` ("we chose not to send"), although the platform might already have it                   | The chaos suite, with a real `SIGKILL`: "never calls the killed send unsent" in [`chaos.test.ts`](../packages/destinations/delivery/test/chaos.test.ts). It now stays `unknown` | [#24](https://github.com/zain2983/lead-lifecycle-pipeline/pull/24), commit `a0115fc`; [ADR 0002](adr/0002-queue-and-db.md#phase-11-what-the-chaos-suite-showed-2026-11-30)   |
| A refused Google access token left the delivery `pending` with no reason                                                                                          | The same phase's failure tests: "ends a refused Google token as rejected auth" in [`error-classes.test.ts`](../packages/destinations/delivery/test/error-classes.test.ts)       | [#24](https://github.com/zain2983/lead-lifecycle-pipeline/pull/24); [ADR 0002](adr/0002-queue-and-db.md#phase-11-what-the-chaos-suite-showed-2026-11-30)                     |
| A reconciliation of one day called an older lead's stage change "unexplained": a false alarm in the report meant to be trusted                                    | The incident drill and a day-by-day check in [`month.test.ts`](../apps/worker/test/month.test.ts)                                                                               | [#26](https://github.com/zain2983/lead-lifecycle-pipeline/pull/26), commit `96b6fda`; [Phase 13 evidence](evidence/phase-13/README.md#what-the-checks-caught-while-building) |
| The personal-data redaction patterns took seconds on 100 kB of unbroken text, up to 23 s for one input (a denial-of-service risk, since callers choose that text) | A measurement, then a time limit in [`redact.test.ts`](../packages/core/test/redact.test.ts)                                                                                    | [#25](https://github.com/zain2983/lead-lifecycle-pipeline/pull/25), commit `dd698b5`; [Phase 14 evidence](evidence/phase-14/security.md)                                     |
| After merging `main`, the automatically merged `pnpm-lock.yaml` had lost an entry the merged tree needed                                                          | CI's frozen-lockfile install: `ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY`                                                                                                            | [#21](https://github.com/zain2983/lead-lifecycle-pipeline/pull/21), commit `c930a8f`                                                                                         |

### Missed by the tests, found later

These had already passed the checks of their time.

| What was wrong                                                                                                                                                                                        | What found it                                                                               | Where                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic emails used `*.test`, which HubSpot rejects: the first live seed failed. The offline fake had accepted them                                                                                 | The first run against a real HubSpot test account                                           | [#7](https://github.com/zain2983/lead-lifecycle-pipeline/pull/7)                                                                                     |
| Database connections to the hosted Postgres were not encrypted                                                                                                                                        | A check during the live runs; now refused in code ([ADR 0007](adr/0007-tls-to-supabase.md)) | [#13](https://github.com/zain2983/lead-lifecycle-pipeline/pull/13)                                                                                   |
| The approvals page, with lead quotes and approvers' names, was public, and the OAuth callback accepted any `state` that matched a cookie the caller could set. Both had already been merged to `main` | The security pass, an agent reading the code against a threat model                         | [#25](https://github.com/zain2983/lead-lifecycle-pipeline/pull/25); [Phase 14 evidence](evidence/phase-14/security.md#found-and-fixed-along-the-way) |

## The agent inside the product

The triage workflow is a separate use of AI, with its own checks: a person approves every proposal, code (not the
model) decides what may be written, and a version is promoted only if it passes the
[eval gate](../evals/README.md). See the [triage case study](case-studies/agent/eval-write-up.md).

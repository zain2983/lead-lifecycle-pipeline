# Phase 5: the triage workflow on Sim

Run on 2026-11-28 UTC (2026-11-29 local) on the author's Mac: self-hosted Sim **v0.9.66** with the `sim` CLI
**2.3.0**, Gemini `gemini-3.5-flash-lite` through Sim's BYOK secret, the local Postgres (database `phase5`), and the
HubSpot developer test account `demo` (portal 248175909). All data is synthetic. Nothing ran on Supabase, Vercel or
Sim Cloud. Run, workflow and contact IDs belong to these two test instances. No secrets, emails or phone numbers are
in these files.

- **Workflow:** `lead-triage` (`8aa52681-eaa3-425a-bbe0-eca63d222e84`), **deployed version 1**.
- **Decision record:** [ADR 0008](../../adr/0008-what-guards-the-triage-write.md).

## Files

| File                                  | What                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `01-deploy-v1.txt`                    | `check`, `status`, `apply --dry-run`, `apply --yes --deploy`, `versions list`                    |
| `02-retry-safety-live.txt`            | `sim-live.test.ts` against the deployed version: the three retry checks                          |
| `03-draft-runs-and-notification.json` | Three runs of the draft before deploying, and the Human block's notification exactly as received |
| `04-e2e-approve.txt`                  | The end-to-end run: webhook → queue → Sim → approval → HubSpot → webhooks                        |
| `05-e2e-replay.txt`                   | The same job replayed, the same run ID executed again, the pause point resumed again             |
| `06-protected-contact.json`           | A later run on the approved contact: blocked, no changes                                         |
| `07-e2e-lost-notification-reject.txt` | Notification fails: the worker records the approval itself; reject writes nothing                |
| `08-sim-trace.txt`                    | The Sim trace of the approved run                                                                |
| `09-llm-calls.txt`                    | Every lead-triage run on the instance (7, one model call each)                                   |
| `scripts/`                            | The scripts behind 04–07                                                                         |

## How it was produced

```sh
docker compose -f infra/sim/docker-compose.yml -f <egress override> up -d --wait   # EGRESS_ALLOWED_HOSTS=host.docker.internal
# sim README, section 6: three workspace secrets, then
sim workflows source check  --dir sim/lead-triage
sim workflows source create --dir sim/lead-triage --workspace <ws> --dry-run, then --yes
sim workflows source apply  --dir sim/lead-triage --yes --deploy                     # version 1
SIM_LIVE_TESTS=1 pnpm --filter @repo/worker exec vitest run test/sim-live.test.ts
# end to end
pnpm build && pnpm --filter @repo/web start                    # :3100, PUBLIC_WEBHOOK_URL=<tunnel>/api/webhooks/hubspot
GODEBUG=netdns=go cloudflared tunnel --url http://localhost:3100
pnpm --filter @repo/worker start
# webhooks-hsmeta.json targetUrl -> tunnel (not committed), then:
(cd integrations/hubspot-app/dev && pnpm exec hs project upload --force)             # build #2
node scripts/create-lead.mjs; node scripts/contact-history.mjs <contactId>
node scripts/approve.mjs <approvalId>                          # env: ADMIN_PASSCODE
```

`GODEBUG=netdns=go` was needed because one of the two addresses of `api.trycloudflare.com` didn't answer from this
network: twelve attempts without it timed out, and the first with it registered. The tunnel, the web app, the worker
and Sim were stopped afterwards and the `targetUrl` edit reverted.

## The end-to-end run (done when)

| Step (UTC)                                                                                       | Proof                                                                               |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 20:50:40 contact `609146473202` created in `demo`                                                | `04`, `201`                                                                         |
| webhooks stored, `object.creation` → `triage` job                                                | `04`, web log                                                                       |
| 20:50:51 Lead upserted, `AgentRun` written, run `triage_a39e9018…` accepted by Sim               | worker log, 1.3 s for the whole job                                                 |
| 20:50:54 notification → pending `Approval`                                                       | web log                                                                             |
| approve with a wrong passcode `401`; approve `200`; approve again `409`; reject afterwards `409` | `04`                                                                                |
| 20:51:16 worker resumes; Sim assigns resume run `0eb79852-…`                                     | worker log                                                                          |
| 20:51:18 HubSpot written: disposition, confidence, lead status, lifecycle stage                  | contact history: **one** entry per property (plus HubSpot's own `lead` at creation) |
| three `propertyChange` webhooks stored, routed `ownChange`, `enqueued: 0`                        | web log, `crm_event` rows 675–677, one `triage` job in total                        |
| console shows both run IDs and `written`                                                         | `04`, page text                                                                     |

The approval was posted to the console's own endpoint by a script. **A person normally clicks it.**

**The write's webhooks** (PLAN v2.5): `changeSource: INTEGRATION`, `sourceId: 64126410`. That is the same `sourceId`
as the contact creation made with the `demo` service key, which is also the key behind Sim's `HubSpot demo`
credential. So `sourceId` identifies the key, not Sim.

## v2 live run (2026-12-01)

Version 2 has since made one approved write and one rejected proposal against `demo`, both decided by a script (no
person clicked), without a tunnel: [`../sim-v2-live/`](../sim-v2-live/README.md). The rest of this file is about
version 1.

## Retry safety (step 6)

| Case                             | Offline test (CI)                                     | Live                                                            |
| -------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------- |
| Queue retry                      | `propose.test.ts`: lost answer, retry, `409`, one run | `02`: second execute `409 RUN_ID_CONFLICT`                      |
| Double approve                   | `approvals.test.ts`, `sim-approvals.test.ts`          | `02`: second resume `409`, twice; `04`: console `409`; `05`     |
| Replay, same contact and version | `propose.test.ts`                                     | `02`, `05`: `already_started`, `409`, contact history unchanged |

`sim-live.test.ts` runs only with **`SIM_LIVE_TESTS=1`** (plus `SIM_*` in `.env`) and makes one model call. Its input
is a snapshot, so it can't write to HubSpot; the single-write half is `04`/`05`.

## Verified

- `sim workflows source check` passes (0 errors); v1 deployed.
- A strict response schema works with Gemini through Sim: the answer's fields are the Agent block's outputs. There is
  no `content` output in that case (the server's lint refuses a reference to it).
- The seeded prompt-injection lead (`s42-demo-01`) was proposed as `spam`, ignoring its instruction (one run).
- Notification: JSON survives quotes and newlines in the lead's text; the shared-secret header arrives from a
  workspace secret. A missing contact ID arrives as the text `"null"`.
- Sim needs `EGRESS_ALLOWED_HOSTS=host.docker.internal` to reach the Mac (set from the start here; the refusal
  without it was not reproduced).
- A failed notification doesn't fail the run: it paused, and the worker built the approval from the paused run 5 s
  later (`07`). Rejecting it resumed with `approved: false`; HubSpot unchanged.
- A second resume answers `409` with either `Pause point already resumed or in progress` (immediately) or
  `Paused execution is not resumable` (later). Neither has a detail code.
- Resume answers `202` with a new run ID for an API run, and `200` with the result for a synchronous manual run.
- **`GET /api/v2/logs/{resumeRunId}` is `404`.** The whole trace, before and after the pause, is under the proposal
  run ID. Run status works for both IDs.
- A contact with an approved disposition is blocked on a later run (`06`).
- Sim's reported `cost.total` per run was about 0.006 (Sim's figure; the free tier billed nothing).

## Assumed, or not verified

- **Company read:** no `demo` contact has an associated company, so `Get Company` never ran live.
- The `blocked`, `held_after_approval` (record changed while waiting) and health-word paths ran only in tests, except
  the protected-disposition block above.
- The privacy purge of agent rows and job outputs ran only against local Postgres, not from a live GDPR delete.
- What `changeSource` an **OAuth-app** write carries is still unknown: only Sim (service key) writes in this flow.
- The first lead's two webhooks arrived as `attemptNumber: 2`, shortly after the upload; the earlier attempts never
  reached this server. The cause wasn't checked. The second lead's property change arrived as attempt 0.
- The model comparison on **Cerebras was skipped: there is no Cerebras key**.
- Prompt quality isn't measured: confidence was 0.95–1 on these easy inputs. That is Phase 6's job.

## Limits of v1

- It reads one contact, so it can't find duplicates or know a service area on a live lead. A snapshot can carry
  `possibleDuplicates` and `serviceArea`.
- A live lead counts as sensitive (its vertical is unknown), so a health word anywhere in the notes blocks it.
- A run that fails on Sim isn't started again: its run ID is claimed.
- The Approvals page can be read by anyone who can reach the app (synthetic data); only decisions need the passcode,
  and there is no rate limit on it.
- The purge can't reach Sim's own logs and paused-run snapshots.

## Blocked on Zain

Production approvals (Vercel's `/api/sim/approvals` and console). Nothing here was deployed.

1. Vercel project env (production): `SIM_APPROVAL_SECRET` (`openssl rand -hex 24`) and `ADMIN_PASSCODE`
   (`openssl rand -base64 24`). Redeploy. `DATABASE_URL` is already set; no migration is added by this phase.
2. In Sim: set the workspace secrets `SIM_APPROVAL_SECRET` (the same value) and
   `SIM_APPROVALS_URL=https://lead-lifecycle-pipeline.vercel.app/api/sim/approvals`.
3. The local worker must then use the production database, with `SIM_TRIAGE_*` set.
4. Optional: a Cerebras API key for the comparison model.

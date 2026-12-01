# Version 6: one approved and one rejected live run

Run on 2026-12-01 UTC on the author's Mac: self-hosted Sim **v0.9.66**, the `sim` CLI **2.3.0**, Gemini
`gemini-3.5-flash-lite`, local Postgres (database `simv6live`), the web app on `:3100`, the unmodified local worker,
and the HubSpot developer test account `demo`. All data is synthetic. Nothing ran on Supabase, Vercel or Sim Cloud.

- **Workflow:** `lead-triage` (`8aa52681-eaa3-425a-bbe0-eca63d222e84`), **deployed version 6**, deployment version ID
  `5ba531aa-910d-4a46-8b37-6c6e0b61d278`. It was already the active version; nothing was deployed. Its model, system
  prompt, response schema and function code matched `sim/lead-triage` (`01-version.txt`).
- **Both decisions were posted by a script that an AI coding agent ran. No person clicked**, and no person reviewed
  either proposal before it was decided. The stored approver says so.
- **The quote check removed nothing** in either run: `quoteCheck` is `{"failed": [], "downgradedFrom": null}`
  (`05-sim-trace.txt`).

## Result

| Step (UTC)                                                                                         | Proof      |
| -------------------------------------------------------------------------------------------------- | ---------- |
| 14:27:42 contact `610453636842` created; `triage` job stored and enqueued                          | `02`       |
| 14:27:44 worker starts run `triage_656f7fec…`, version 6; Sim pauses it and posts the notification | `02`, `05` |
| 14:28:01 wrong passcode `401`; approve `200`; approve again `409`; reject afterwards `409`         | `02`       |
| 14:28:03 worker resumes; resume run `bd682f54-f47d-4b30-9673-755c4d8a3c17`                         | `02`       |
| 14:28:05 contact read again, then written: **one** history entry per property, `INTEGRATION`       | `02`, `05` |
| 14:28:15 first run: the same run ID executed again `409`; second resume `409`                      | `04`       |
| 14:28:21 second contact `610444828358`; run `triage_68df51de…`, version 6, pauses                  | `03`       |
| 14:28:32 wrong passcode `401`; reject `200`; reject again `409`; approve afterwards `409`          | `03`       |
| 14:28:33 worker resumes; resume run `3a7912eb-6687-4abe-b7ca-3e02a280e6ae`                         | `03`       |
| 14:28:38 outcome `rejected`; no `Reread Contact` or `Update Contact` span                          | `03`, `05` |
| 14:28:40 second contact's history unchanged                                                        | `03`       |
| 14:28:41 for each run: the same run ID executed again `409`; second resume `409`                   | `04`       |
| 14:28:42 first contact still has one entry per written property                                    | `04`       |

Written on the first contact: `triage_disposition` `qualified`, `triage_confidence` `1`, `hs_lead_status` `OPEN`,
`lifecyclestage` `marketingqualifiedlead`. The history entries carry `sourceType: INTEGRATION`, `sourceId: 64126410`.
That is the service key's ID, the same as on the contact's creation, so it doesn't identify Sim
([Phase 5](../phase-5/README.md)).

**Model calls: 2** (one model span per run; Sim lists two runs of the workflow from 14:20 UTC, after the day's eval
runs). Sim's own cost figures are 0.0059 and 0.0059.

**One doubtful fact passed the check.** In the second proposal the model filed `12 seats` as `company_size`. The words
are in the lead, so the quote check keeps the fact: it doesn't test whether a quote supports its field
([version 6](../v6/README.md#what-this-doesnt-show)). That proposal was the one rejected, by plan and not because of
this.

## How it differs from the Phase 5 run

As in the [version 2 run](../sim-v2-live/README.md):

- **No tunnel, so HubSpot delivered no webhook.** `scripts/lead.ts` created the contact with the `demo` service key,
  built the `object.creation` event itself (stored with `change_source` `SCRIPT_BUILT_EVENT`) and passed it to the web
  receiver's intake function, which stored it and enqueued the `triage` job. Signature checking and delivery were not
  exercised. From the job onwards the path is the app's own.
- **The OAuth install was copied, not made again.** The worker reads the contact through the portal's install. Its one
  `oauth_token` row (refresh token encrypted) was copied from the local database `app` into `simv6live` and deleted
  from `simv6live` afterwards. The refresh did not rotate the token.
- The write's own property-change webhooks were not received, so their routing was not checked here.

The two leads have version 2's messages under new names and companies.

## How it was produced

Sim was started from the main checkout, whose `infra/sim/.env` holds its settings. The root `.env` of the worktree had
`SIM_TRIAGE_WORKFLOW_VERSION=6`.

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait   # EGRESS_ALLOWED_HOSTS=host.docker.internal
sim workflows versions list <workflowId>
(cd evals && pnpm exec tsx zz-drift.ts)                          # a copy of scripts/drift.ts, in evals/
pnpm turbo run build --filter=@repo/web && pnpm --filter @repo/web start
pnpm --filter @repo/worker start
(cd apps/web && pnpm exec tsx zz-lead.ts 1)                      # a copy of scripts/lead.ts
node docs/evidence/phase-5/scripts/contact-history.mjs <contactId>             # before and after each decision
node docs/evidence/sim-v6-live/scripts/decide.mjs <approvalId> approve         # env: ADMIN_PASSCODE
(cd apps/worker && pnpm exec tsx zz-after.ts)                    # a copy of scripts/after.ts
(cd apps/web && pnpm exec tsx zz-lead.ts 2)
node docs/evidence/sim-v6-live/scripts/decide.mjs <approvalId> reject
(cd apps/worker && pnpm exec tsx zz-after.ts)
sim logs get <proposalRunId> --trace --no-include-workflow-state > run.json
python3 -I docs/evidence/sim-v6-live/scripts/trace.py run.json
```

The web app, the worker and Sim were stopped afterwards.

## Files

| File                   | What                                                                   |
| ---------------------- | ---------------------------------------------------------------------- |
| `01-version.txt`       | The active version, and its match with the local source                |
| `02-approve.txt`       | Lead 1: job, notification, proposal, decision, resume, contact history |
| `03-reject.txt`        | Lead 2: the same, rejected; history before and after                   |
| `04-second-resume.txt` | Run status with version; the `409`s; contact 1's history after them    |
| `05-sim-trace.txt`     | Sim's traces of both runs, with the quote check, and its run list      |
| `06-database.txt`      | Runs, approvals, leads, events and jobs in `simv6live`                 |
| `scripts/`             | The scripts used (version 2's, adapted; history is Phase 5's script)   |

## Not covered

- A person clicking Approve or Reject.
- The quote check removing something from a live answer: still only in tests.
- The `held_after_approval` path (record changed while waiting): still only in tests.
- Two easy leads, one run each. This says nothing about quality; that is [version 6's gate](../v6/README.md).

# Version 2: one approved and one rejected live run

Run on 2026-12-01 UTC on the author's Mac: self-hosted Sim **v0.9.66**, the `sim` CLI **2.3.0**, Gemini
`gemini-3.5-flash-lite`, local Postgres (database `simlive`), the web app on `:3100`, the unmodified local worker, and
the HubSpot developer test account `demo`. All data is synthetic. Nothing ran on Supabase, Vercel or Sim Cloud.

- **Workflow:** `lead-triage` (`8aa52681-eaa3-425a-bbe0-eca63d222e84`), **deployed version 2**, deployment version ID
  `03779afe-070f-48e2-90ef-601230417a53`. It was already the active version; nothing was deployed. Its model, system
  prompt, response schema and function code matched `sim/lead-triage` (`01-version.txt`).
- **Both decisions were posted by a script that an AI coding agent ran. No person clicked**, and no person reviewed
  either proposal before it was decided. The stored approver says so.

## Result

| Step (UTC)                                                                                         | Proof      |
| -------------------------------------------------------------------------------------------------- | ---------- |
| 09:16:44 contact `610192163567` created; `triage` job stored and enqueued                          | `02`       |
| 09:16:46 worker starts run `triage_c9bfec37…`, version 2; Sim pauses it and posts the notification | `02`, `05` |
| 09:17:02 wrong passcode `401`; approve `200`; approve again `409`; reject afterwards `409`         | `02`       |
| 09:17:03 worker resumes; resume run `2ff0d56d-bda2-47f2-a4cc-1dcd95472246`                         | `02`       |
| 09:17:06 contact read again, then written: **one** history entry per property, `INTEGRATION`       | `02`, `05` |
| 09:17:31 first run: the same run ID executed again `409`; second resume `409`                      | `04`       |
| 09:17:38 second contact `610364270296`; run `triage_b997b07b…`, version 2, pauses                  | `03`       |
| 09:17:50 reject `200` (then `409` twice); resume run `7ff1d9b0-725e-4525-966e-bd912349dd37`        | `03`       |
| 09:17:59 outcome `rejected`; no `Reread Contact` or `Update Contact` span; history unchanged       | `03`, `05` |
| 09:18:01 for each run: the same run ID executed again `409`; second resume `409`                   | `04`       |

Written on the first contact: `triage_disposition` `qualified`, `triage_confidence` `1`, `hs_lead_status` `OPEN`,
`lifecyclestage` `marketingqualifiedlead`. The history entries carry `sourceType: INTEGRATION`, `sourceId: 64126410`.
That is the service key's ID, the same as on the contact's creation, so it doesn't identify Sim
([Phase 5](../phase-5/README.md)).

**Model calls: 2** (one model span per run; Sim lists two runs of the workflow that day). Sim's own cost figures are
0.0059 and 0.0056.

## How it differs from the Phase 5 run

- **No tunnel, so HubSpot delivered no webhook.** `scripts/lead.ts` created the contact with the `demo` service key,
  built the `object.creation` event itself (stored with `change_source` `SCRIPT_BUILT_EVENT`) and passed it to the web
  receiver's intake function, which stored it and enqueued the `triage` job. Signature checking and delivery were not
  exercised. From the job onwards the path is the app's own.
- **The OAuth install was copied, not made again.** The worker reads the contact through the portal's install. Its one
  `oauth_token` row (refresh token encrypted) was copied from the local database `app` into `simlive` and deleted from
  `simlive` afterwards.
- The write's own property-change webhooks were not received, so their routing was not checked here.

## How it was produced

Sim was started from the main checkout, whose `infra/sim/.env` holds its settings.

```sh
docker compose -f infra/sim/docker-compose.yml up -d --wait     # EGRESS_ALLOWED_HOSTS=host.docker.internal in .env
(cd evals && pnpm exec tsx zz-drift.ts)                          # a copy of scripts/drift.ts, in evals/
pnpm turbo run build --filter=@repo/web && pnpm --filter @repo/web start
pnpm --filter @repo/worker start
(cd apps/web && pnpm exec tsx zz-lead.ts 1)                      # a copy of scripts/lead.ts
node docs/evidence/sim-v2-live/scripts/decide.mjs <approvalId> approve    # env: ADMIN_PASSCODE
(cd apps/web && pnpm exec tsx zz-lead.ts 2)
node docs/evidence/sim-v2-live/scripts/decide.mjs <approvalId> reject
(cd apps/worker && pnpm exec tsx zz-after.ts)                    # a copy of scripts/after.ts
node docs/evidence/phase-5/scripts/contact-history.mjs <contactId>
sim logs get <proposalRunId> --trace --no-include-workflow-state > run.json
python3 -I docs/evidence/sim-v2-live/scripts/trace.py run.json
```

The web app, the worker and Sim were stopped afterwards.

## Files

| File                   | What                                                                   |
| ---------------------- | ---------------------------------------------------------------------- |
| `01-version.txt`       | The active version, and its match with the local source                |
| `02-approve.txt`       | Lead 1: job, notification, proposal, decision, resume, contact history |
| `03-reject.txt`        | Lead 2: the same, rejected; history before and after                   |
| `04-second-resume.txt` | Run status with version; the `409`s; contact 1's history after them    |
| `05-sim-trace.txt`     | Sim's traces of both runs and its run list                             |
| `06-database.txt`      | Runs, approvals, leads, events and jobs in `simlive`                   |
| `scripts/`             | The scripts used (new here; `contact-history.mjs` is Phase 5's)        |

## Not covered

- A person clicking Approve or Reject.
- The `held_after_approval` path (record changed while waiting): still only in tests.
- Two easy leads, one run each. This says nothing about quality; that is [Phase 6](../phase-6/README.md).

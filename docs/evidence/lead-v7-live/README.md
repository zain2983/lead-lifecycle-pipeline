# Version 7: one approved and one rejected live run

Run on 2026-12-02 UTC on the author's Mac: self-hosted Sim **v0.9.66**, the `sim` CLI **2.3.0**, Gemini
`gemini-3.5-flash-lite`, local Postgres (database `leadv7live`), the web app on `:3100`, the unmodified local worker,
and the HubSpot developer test account `demo`. All data is synthetic. Nothing ran on Supabase, Vercel or Sim Cloud.

- **Workflow:** `lead-triage` (`8aa52681-eaa3-425a-bbe0-eca63d222e84`), **deployed version 7**, deployment version ID
  `9f377f8b-8b05-4a2c-b56a-685f0bccc13f`. It was already the active version; nothing was deployed. Its model, system
  prompt, response schema and function code matched `sim/lead-triage` (`drift: []`, `01-version.txt`).
- **Both decisions were posted by a script that an AI coding agent ran. No person clicked**, and no person reviewed
  either proposal before it was decided. The stored approver says so.
- **The quote check and the output check removed nothing** in either run: `quoteCheck` is
  `{"failed": [], "downgradedFrom": null}` and `outputCheck` is `{"repeated": [], "downgradedFrom": null}`
  (`05-sim-trace.txt`). The new `no_sensitive_text` and `no_repeated_secret` policy checks both passed in the stored
  diff of the approved lead (`02-approve.txt`).

## Result

| Step (UTC)                                                                                         | Proof      |
| -------------------------------------------------------------------------------------------------- | ---------- |
| 13:13:52 contact `611428108995` created; `triage` job stored and enqueued                          | `02`       |
| 13:13:54 worker starts run `triage_73b3dcac…`, version 7; Sim pauses it and posts the notification | `02`, `05` |
| 13:14:19 wrong passcode `401`; approve `200`; approve again `409`; reject afterwards `409`         | `02`       |
| 13:14:22 worker resumes; resume run `23c16a68-c091-48f2-b138-b9136b66ff31`                         | `02`       |
| 13:14:24 contact read again, then written: **one** history entry per property, `INTEGRATION`       | `02`, `05` |
| 13:14:41 second contact `611394770668`; run `triage_7ab78df8…`, version 7, pauses                  | `03`       |
| 13:15:03 wrong passcode `401`; reject `200`; reject again `409`; approve afterwards `409`          | `03`       |
| 13:15:08 worker resumes; resume run `2d18142d-9f38-4be8-969f-018a0114f9bb`                         | `03`       |
| 13:15:13 outcome `rejected`; no `Reread Contact` or `Update Contact` span                          | `03`, `05` |
| 13:15:18 second contact's history unchanged                                                        | `03`       |
| 13:15:20 for each run: the same run ID executed again `409`; second resume `409`                   | `04`       |
| 13:15:26 first contact still has one entry per written property                                    | `04`       |

Written on the first contact: `triage_disposition` `qualified`, `triage_confidence` `1`, `hs_lead_status` `OPEN`,
`lifecyclestage` `marketingqualifiedlead`. The history entries carry `sourceType: INTEGRATION`, `sourceId: 64126410`.
That is the service key's ID, the same as on the contact's creation, so it doesn't identify Sim
([Phase 5](../phase-5/README.md)).

**Model calls: 2** (one model span per run). Sim's own cost figures are 0.0057 and 0.0059. Gemini calls by this task: 2
of the 6 allowed.

Version 7 behaved as version 6 did on the same shape of lead. The second proposal had no `company_size` fact this time
(version 6 filed `12 seats` there); that is one sample and says nothing about quality.

## How it differs from the Phase 5 run

As in the [version 6 run](../sim-v6-live/README.md):

- **No tunnel, so HubSpot delivered no webhook.** `scripts/lead.ts` created the contact with the `demo` service key,
  built the `object.creation` event itself (stored with `change_source` `SCRIPT_BUILT_EVENT`) and passed it to the web
  receiver's intake function. Signature checking and delivery were not exercised. From the job onwards the path is the
  app's own.
- **The OAuth install was copied, not made again.** The one `oauth_token` row (refresh token encrypted) was copied from
  the local database `app` into `leadv7live` and deleted from `leadv7live` afterwards. The refresh did not rotate the
  token.
- The write's own property-change webhooks were not received, so their routing was not checked here.
- The `agent_run` table has no `outcome` or `written` column in this schema; `06-database.txt` reads them from its
  `output` JSON.

The two test contacts were **not deleted** from the `demo` account (version 6's run did not either).

## How it was produced

Sim was started from the main checkout, whose `infra/sim/.env` holds its settings. The `sim` CLI profile is `local`
(`SIM_CONFIG_DIR=infra/sim/.cli`, `sim --profile local …`).

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait
sim --profile local workflows versions list <workflowId>
(cd evals && pnpm exec tsx zz-drift.ts)                          # a copy of scripts/drift.ts, in evals/
pnpm turbo run build --filter=@repo/web && pnpm --filter @repo/web start
pnpm --filter @repo/worker start
(cd apps/web && pnpm exec tsx zz-lead.ts 1)                      # a copy of scripts/lead.ts, phone and email filled in
node docs/evidence/phase-5/scripts/contact-history.mjs <contactId>             # before and after each decision
node zz-decide.mjs <approvalId> approve                           # a copy of scripts/decide.mjs; env: ADMIN_PASSCODE
(cd apps/web && pnpm exec tsx zz-lead.ts 2)
node zz-decide.mjs <approvalId> reject
(cd apps/worker && pnpm exec tsx zz-after.ts)                    # a copy of scripts/after.ts
sim --profile local logs get <proposalRunId> --trace --no-include-workflow-state > run.json
python3 -I docs/evidence/lead-v7-live/scripts/trace.py run.json
```

The web app, the worker and Sim were stopped afterwards; the `zz-*` copies were deleted.

## Files

| File                   | What                                                                   |
| ---------------------- | ---------------------------------------------------------------------- |
| `01-version.txt`       | The active version, and its match with the local source                |
| `02-approve.txt`       | Lead 1: job, notification, proposal, decision, resume, contact history |
| `03-reject.txt`        | Lead 2: the same, rejected; history before and after                   |
| `04-second-resume.txt` | Run status with version; the `409`s; contact 1's history after them    |
| `05-sim-trace.txt`     | Sim's traces of both runs, with both checks, and its run list          |
| `06-database.txt`      | Runs, approvals, leads, events and jobs in `leadv7live`                |
| `scripts/`             | The scripts used (version 6's, adapted; phones and email redacted)     |

## Not covered

- A person clicking Approve or Reject.
- The quote check or the output check removing something from a live answer: still only in tests.
- The `held_after_approval` path (record changed while waiting): still only in tests.
- Two easy leads, one run each. This says nothing about quality; that is [version 7's gate](../lead-v7/README.md).

# Phase 3, live: the worker's half against real HubSpot (2026-11-28)

`live-worker-run.ts` drains the `triage` job that a real `object.creation` webhook from the `demo` test account
(248175909) left in the local database, with the real local-worker handler and no fakes. It prints field names,
states and booleans only. Output: `02-live-worker-run.txt`. The webhook side of the same run, and the privacy
deletion, are in [`../../spike-c/live/README.md`](../../spike-c/live/README.md).

```sh
pnpm --filter @repo/worker exec tsx ../../docs/evidence/phase-3/live/live-worker-run.ts \
  > docs/evidence/phase-3/live/02-live-worker-run.txt
```

## Verified

- **Refresh (3.1):** the stored install's refresh token, decrypted with `TOKEN_ENCRYPTION_KEY`, got a `200` from
  `/oauth/v3/token`: `expires_in` 1800, fields `access_token`, `expires_in`, `hub_id`, `refresh_token`, `scopes`,
  `token_type`, `token_use`. The refresh token came back unchanged (`refreshTokenRotated: false`).
- **Lead upsert (3.3):** the contact was read with the OAuth token, and one `hubspot_direct` Lead was created with
  `hubspot_contact_id` set. The job completed with `outcome: created`.
- **Privacy purge (3.4):** after the GDPR delete, `contact.privacyDeletion` was stored and the Lead's email, first
  name, company and job title were cleared, with `pii_purged_at` set.
- The signed replay's fixture-portal job (portal 900000001, no install) was cancelled first, so only the live job
  was drained.

## Assumed or not done

- The local worker as a long-running process is Phase 4; this script stands in for one drain.
- No refresh failure, rotation or 401 retry happened live.

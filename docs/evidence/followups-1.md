# Follow-ups 1: the decided items from the Phase 9 to 16 findings

- **Date:** 2026-12-01. **Branch:** `fix/followups-1`, with `origin/main` merged up to PR #28. **Machine:** macOS,
  database `followups` on `localhost:5433`. Sim stayed stopped. Nothing was pushed.
- **No call was made to HubSpot, Salesforce, Meta, Google's APIs, Slack or Better Stack.** Platform answers in
  tests are in-process fakes. Public help pages were read for the two Google citations, and the package
  registry was read by `pnpm install`. The browser tests load Cloudflare's Turnstile with its dummy keys.

## How it was checked

`pnpm lint && pnpm typecheck && turbo run test --concurrency=2` before each commit; `pnpm e2e` for item 4 and
again after the merge. Last run: all passed (3 worker tests skipped: they need a live Sim), 17 browser tests
passed, `pnpm secrets:check` found nothing.

## Items

| #   | What changed                                                                                      | Shown by                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | One website `lead` per person per site and destination (`routing-2`, `repeat_submission`)         | `delivery/test/repeat.test.ts`, `web/test/lead.test.ts`, `worker/test/month.test.ts` (R10)                  |
| 2   | `site.routing_config.sensitiveGoogleOffline`; unset is `off`; a migration keeps the rehab site on | `core/test/routing.test.ts`, `delivery/test/delivery.test.ts`                                               |
| 3   | Salesforce changes counted at `stage_events` (`recon-2`)                                          | `worker/test/salesforce.test.ts`                                                                            |
| 4   | Failed console logins limited; security headers; Sim notification timestamp window                | `web/test/console.test.ts`, `sim-approvals.test.ts`, `security-headers.test.ts`, `web/e2e/security.spec.ts` |
| 5   | Value estimates and retention recorded; heartbeat runbook; `SALESFORCE_*` in the two workflows    | the diffs; the workflow files parse as YAML                                                                 |
| 6   | `ops corrections uploaded` records Google's result per row                                        | `corrections/test/corrections.test.ts`, `worker/test/ops.test.ts`                                           |

## Observed

- **Item 1, with the rule removed** (temporarily, then restored): 18 records of the seeded month failed "appears
  once" with `2 conversions of this action for one person reach this destination`. With the rule: none.
- **Seeded month, `routing-1` to `routing-2`:** Google released 123 → 119, Meta 73 → 67; unexplained gap 0.
  Regenerated in `phase-13/`. The incident drill's daily counts were unchanged.
- **Item 4:** a probe page that loads an outside image failed the browser test with
  `CSP-VIOLATION img-src https://example.com/probe.png`, so the check can fail. The probe was deleted.
- **Sim timestamp:** the notification captured in Phase 5 carries `x-webhook-timestamp`
  (`phase-5/03-draft-runs-and-notification.json`). Sim doesn't sign it.

## Sources

- [Conversion counting options](https://support.google.com/google-ads/answer/3438531): "One" counts one
  conversion **per ad click**. One per person per site is our stricter rule, not Google's.
- [Import using files](https://support.google.com/google-ads/answer/7014069) and
  [adjustments](https://support.google.com/google-ads/answer/7686280): a downloaded result file has a `Results`
  column. Neither shows an adjustment result file or the success wording.

## Unverified

- The upload result format for adjustments (item 6).
- The timestamp check against a running Sim.
- The headers and the login limit on Vercel.
- `sweeper.yml` and `reconcile.yml` on GitHub Actions.
- The new migration on the hosted database.

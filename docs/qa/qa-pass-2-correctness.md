# QA pass 2 (correctness), 2026-12-02

Scope: the delivery core read for bugs that lose, duplicate or misstate a conversion: `packages/queue`,
`packages/destinations/delivery`, `packages/identity`, `packages/corrections`, `packages/reconciliation`, the routing
rules in `packages/core`. Out of scope: ticket triage, `packages/crm-hubspot/fixtures/`, and the security pass's files.
No live platform was called; no Gemini; Sim not started.

## Fixed

| #   | Severity      | Where                                                          | What was wrong                                                                                                                                                                                                                                                                                                                                             | Test                                                                                                                                                                                                                       |
| --- | ------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | medium (test) | `packages/destinations/delivery/test/chaos.test.ts`            | The chaos test failed once in CI with `expected 'retry' to be 'active'`. **The test was wrong, not the claim expiry.** The queue's 4 s time limit is enforced by the killed child's own pg-boss worker: if more than 4 s passed between fetching the job and `SIGKILL` (a slow runner), the worker failed its own job into `retry` before the test looked. | Reproduced the exact message by delaying the kill 5 s. Now the limit is 600 s and the dead claim is aged in SQL (`expireDeadClaim`) instead of three `sleep(5_000)`. Same probe now passes; the file passes 20 of 20 runs. |
| 2   | medium        | `delivery/src/events.ts`, `crm-hubspot/src/conversion-read.ts` | A HubSpot deal in another currency had its amount recorded and sent as **USD** (every value is labelled `CURRENCY = "USD"`; the deal read never asked for `deal_currency_code`). A EUR 2,400 win was reported as $2,400.                                                                                                                                   | `delivery.test.ts` › "sends no value for a deal in another currency" (failed before: `[2400, 'USD']`), plus a USD-in-lower-case control. The fix sends no value rather than guess a rate.                                  |

### Round 2 (same day)

| #   | Severity | Where                                                      | What was wrong                                                                                                                                                                                                                                                                                                                                                                                                                 | Test                                                                                                                                                                                                             |
| --- | -------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3   | low      | `delivery/src/ledger.ts`, `apps/worker/src/conversions.ts` | **Clock skew.** A `sending` claim's age was the asking machine's `now()` against an `updated_at` another machine wrote. A sweeper clock over 30 s ahead of the Mac could treat a live claim as dead and resend. The claim is now stamped with the database's `clock_timestamp()` and its age read from the database; follow-ups are queued as seconds from now (`relativeStartAfter`), counted by the database, not as a date. | `clock-skew.test.ts`: both directions failed before (10 min ahead saw `open`, 10 min behind saw `busy`; `relativeStartAfter` did not exist). Chaos tests now age claims in SQL instead of moving the fake clock. |

Chosen: the database clock rather than a skew margin, because a margin only bounds the error. Event-time rules (click too recent, too old) still use the worker's clock on purpose: they compare against times inside records, not another machine's stamp.

**Withdrawn: "a late retry can be lost to a crash" (round 1, wrong).** `retryAs` is awaited inside the job, so a crash or a failing `schedule` before the follow-up is queued leaves the job _active_, not complete. pg-boss expires and retries it, and the retry sends the same event ID (early, ignoring the hours of deferral, which event-ID dedupe makes harmless). A row cannot be left `pending` with no job. No code change; `clock-skew.test.ts` › "fails the job when the follow-up can't be queued" pins it (it passed before any change, so it is a regression guard, not a fix). The sweeper re-queue and writing the job in the ledger transaction were both unnecessary.

## Checked and held (no change)

- Exactly once: the claim is taken under a row lock with the state change in one transaction; a crash between "sent"
  and "ledger written" leaves `pending: sending` → `unknown` after 150 s (above the 120 s job limit and the 20 + 20 + 10 s
  client timeouts), and the resend uses the same event ID (chaos suite, three cases).
- A timeout is `unknown`, never `rejected`/`accepted` (`afterFailure`); a validate-only attempt never counts as a send in
  the reconciliation.
- Identity: email and phone rules match each platform's published rules; ambiguous input returns `null`; no case found
  that normalises to a wrong value.
- Consent and GPC: every send path goes through `routeToDestination` (consent unspecified is withheld; GPC withholds
  Microsoft and TikTok, sends Meta with LDU only where an IP exists, and denies Google personalisation).
- Corrections: the 24 h wait runs from the later of event time and Google's send time; the 54-day limit is checked at
  prepare and again at submit (`deadline`, and `submit.ts:138`).
- Reconciliation planted losses (`packages/reconciliation/test/planted-loss.test.ts`, all caught as unexplained or
  unaccounted): accepted with only a validate-only attempt; accepted on another destination's attempt; a conversion
  with no ledger row and no job; a form lead with no website conversion; a lead the loader dropped.

## Listed, not fixed

| Severity | Finding                                                                                                                                                                                                                                                        | Recommendation                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| medium   | **A change HubSpot never delivered is invisible.** "Unexplained = 0" counts what is in `crm_event` and the queue; a stage change whose webhook never arrived leaves no row, so both sides are missing the same event. Not named in the README's honest limits. | Add it to the honest limits; run `pnpm ops backfill` (which reads HubSpot) on a schedule and report its count beside the reconciliation. |
| info     | Reconciliation's `counts` use the same `where` as the loads, so they catch a chunking or in-memory drop but not a filter that excludes a row.                                                                                                                  | Documented; the planted test covers the first.                                                                                           |

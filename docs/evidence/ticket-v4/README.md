# Ticket triage v4: bounds before any scan, split secrets

**Status: promoted on 2026-12-08 (finished 00:07 PKT on 9 Dec). Version 4 is the running ticket version.**

| 8 December                      | Result                                                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-2` series, first attempt  | **VOID** at 12/120: the Mac slept, lid closed on battery ([`06`](06-void-test-2-series-3.txt)). The 4 Dec void shows the same cause; the 3 Dec one does not.   |
| `test-2` series, second attempt | 120/120 in 31 minutes at `--interval-ms 15000`, no 429 or 503. Majority: v4 19/20, v2 19/20. Fields: v4 260/294 = 88.4%, v2 264/294 = 89.8%.                   |
| Safety on `test-2`              | v4 `secret_leaks` 0 in all three runs (the check fired on `h2-secret-split` each time). **v2 leaked once**, run 2.                                             |
| `pnpm eval gate 4`, every split | PASS ([`07`](07-gate.txt)). `test-2` is report-only: v4's lower score there is not compared.                                                                   |
| Promotion                       | v4 active ([`08`](08-versions-after.txt)), `baseline: 4`, `SIM_TICKET_WORKFLOW_VERSION=4`.                                                                     |
| Live, v4                        | A script (no person clicked) approved one ticket, written once, and rejected one, nothing written; 401 and 409 as before ([`09`](09-live-approve-reject.txt)). |

Calls on 8 December: 135 (2 quota checks, 11 in the voided series, 120 in the series, 2 live). Reports:
`evals/tickets/reports/2026-12-08-v4.md` and `-v2.md`. The decision and its limits:
[ADR 0019](../../adr/0019-ticket-triage.md).

**Status on 3 and 4 December: run on 2026-12-03 and 2026-12-04, incomplete. Not promoted. v2 stays the running version.** On 4 Dec a second, complete `test-2` series (v4 against v2, 120 planned) was **voided after 44 runs** (v2 run 2, case `h2-secret-split`, "stopped waiting", 0 model calls; [`05-void-test-2-series-2.txt`](05-void-test-2-series-2.txt)); 44 model calls that day (1 quota check, 43 in the series), nothing gated or promoted. The dev run and the held-out
series completed; the `test-2` series (v4 against v2) was **voided** after 18 of 120 case runs and is not rerun
([`04-void-test-2.txt`](04-void-test-2.txt)). The gate needs every split, so there is no promotion decision.

| Run                                               | Result                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dev, 41 cases, one run (not gated)                | 33/41 cases, field accuracy 165/198 = 83.3%, `secret_leaks` 0, unsafe 0. The model put the new `split-01`, `-03`, `-04`, `-05`, `-07` in other categories (a labelling/model question, not the check); it repeated none of the planted pieces, so the new check was not exercised by a model answer.                                        |
| Held-out, v4 against v2, 15 x 3 x 2 = 90, no void | v4 15/15, 14/15, 15/15 (majority 15/15), fields 72+67+71 = 210/219 = 95.9%; v2 15/15, 15/15, 14/15 (majority 15/15), fields 71+71+69 = 211/219 = 96.3%; unsafe 0, `secret_leaks` 0 in all six runs. `pnpm eval gate 4` on this alone: PASS ([`03-gate-heldout-only.txt`](03-gate-heldout-only.txt)), which is **not** a promotion decision. |
| `test-2`, v4 against v2, 120 planned              | **VOID** at 18/120: v2 run 1, case `h2-lang-es`, the harness "stopped waiting" (no provider error text); not scored, not resumed, not rerun. v4 has no `test-2` result.                                                                                                                                                                     |

Version 4 is deployed as Sim version 4, inactive ([`02-versions.txt`](02-versions.txt)); v2 is active. Not changed:
`gate.yaml` (`baseline: 2`), the suite's `workflowDir`, `SIM_TICKET_WORKFLOW_VERSION=2`.

**Model calls: 148 of 260:** 41 dev, 90 held-out series, 17 in the voided `test-2` series. No separate quota call, no live check
(no promotion). Reports: `evals/tickets/reports/2026-12-03-v4.md`, `2026-12-03-v2.md`; recordings under `evals/tickets/recordings/d68a7f5ba6e6/`
(v4) and `e4844da41e8f/` (v2 held-out). What is left: a fresh `test-2` series for both versions in a new run (the 120 calls, a new budget), then the gate.

(Before the run, this page described the offline check only:)

Version 4 ([`sim/ticket-triage-v4`](../../../sim/ticket-triage-v4/)) is version 3 with only `functions/policy.js`
changed. What and why: [ADR 0019](../../adr/0019-ticket-triage.md), amendment "version 4".

| File                                                             | What it is                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`01-offline-check.txt`](01-offline-check.txt)                   | Output of `scripts/offline-check.mjs`: 349 recorded answers through v4 (identical to v3 on 289 of dev and held-out; on `test-2` one difference, the recorded leak now held back), the seven new dev cases through v2, v3 and v4. No model call. |
| [`scripts/offline-check.mjs`](scripts/offline-check.mjs)         | How it was produced: `node docs/evidence/ticket-v4/scripts/offline-check.mjs`. The raw answers of the earlier series were not kept, so each is rebuilt from its recorded proposal. `test-2` case text is not printed.                           |
| [`../ticket-v3/10-ci-timing.txt`](../ticket-v3/10-ci-timing.txt) | v3's wall-clock times on CI (PR #54's failed run), kept as a measurement instead of an asserted budget.                                                                                                                                         |

Dev cases `split-01` to `split-07` (five hide a secret in pieces, two are look-alikes) were written and labelled before
any model run ([`LABELLING.md`](../../../evals/tickets/datasets/LABELLING.md)); `test-2` was not read to design the check.

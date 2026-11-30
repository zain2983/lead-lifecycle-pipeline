# Record trace, click dates 2026-10-31 to 2026-11-29

Sampled 10. Available: accepted, recent 33; accepted, old 153; missing, recent 105; missing, old 327.
`?` means the check could not be made; it is not a pass.

| #   | Group            | Record        | Action   | To     | Click ID captured | Kept on the CRM record | Stage met the filter | Action name matches | Time is when it happened | Consent met | Appears once |
| --- | ---------------- | ------------- | -------- | ------ | ----------------- | ---------------------- | -------------------- | ------------------- | ------------------------ | ----------- | ------------ |
| 1   | accepted, recent | 3c890122      | lead     | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 2   | accepted, old    | 66885092      | verified | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 3   | missing, recent  | f06c3687      | lead     | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 4   | missing, old     | cf4906c5      | mql      | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 5   | accepted, recent | 614a82fb      | lead     | meta   | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 6   | accepted, old    | 40036165      | lead     | meta   | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 7   | missing, recent  | 04e24adf      | lead     | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 8   | missing, old     | change 804875 | all      | meta   | **NO**            | ?                      | **NO**               | ?                   | ?                        | **NO**      | ?            |
| 9   | accepted, recent | a2cfce80      | mql      | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 10  | accepted, old    | 26a83545      | mql      | meta   | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |

## First broken handoff, per record

1. `3c890122-b441-4602-9b5b-d48f055db3e6` (google, click date 2026-11-28): no check failed. Reconciliation: passed.
2. `66885092-47e4-4864-916c-4f6edc7af52c` (google, click date 2026-11-10): no check failed. Reconciliation: passed.
3. `f06c3687-7b55-4a83-b6e7-51ae34256a6d` (google, click date 2026-11-25): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
4. `cf4906c5-3e70-4224-a6c4-62137f3daf84` (meta, click date 2026-11-16): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
5. `614a82fb-8e3f-4127-8406-8109c9083802` (meta, click date 2026-11-24): no check failed. Reconciliation: passed.
6. `40036165-9d53-4814-8668-f353ed1403da` (meta, click date 2026-11-21): no check failed. Reconciliation: passed.
7. `04e24adf-7715-4381-91f4-306395c1e7d2` (google, click date 2026-11-29): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
8. `804875` (meta, click date 2026-11-20): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: stage_events: excluded_by_policy correction_candidate.
9. `a2cfce80-f920-4b57-9c5f-74f6aafe9f78` (google, click date 2026-11-28): no check failed. Reconciliation: passed.
10. `26a83545-f2f9-4a15-bbe0-6562c53077f5` (meta, click date 2026-11-04): no check failed. Reconciliation: passed.

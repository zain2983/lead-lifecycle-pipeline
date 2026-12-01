# Record trace, click dates 2026-11-25 to 2026-11-30

Sampled 10. Available: accepted, recent 30446; accepted, old 0; missing, recent 80756; missing, old 0.
`?` means the check could not be made; it is not a pass.

| #   | Group            | Record       | Action         | To     | Click ID captured | Kept on the CRM record | Stage met the filter | Action name matches | Time is when it happened | Consent met | Appears once |
| --- | ---------------- | ------------ | -------------- | ------ | ----------------- | ---------------------- | -------------------- | ------------------- | ------------------------ | ----------- | ------------ |
| 1   | accepted, recent | b24b4828     | lead           | google | yes               | ?                      | yes                  | yes                 | yes                      | yes         | **NO**       |
| 2   | missing, recent  | change 1791  | all            | meta   | **NO**            | ?                      | **NO**               | ?                   | ?                        | **NO**      | ?            |
| 3   | accepted, recent | a213a2ba     | admit          | meta   | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 4   | missing, recent  | e66f260f     | mql            | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 5   | accepted, recent | fa6c7bc1     | lead           | google | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 6   | missing, recent  | 2b472741     | lead           | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 7   | accepted, recent | 8c3c80fa     | showed         | google | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 8   | missing, recent  | 66b46404     | qualified_call | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 9   | accepted, recent | e7b14d54     | lead           | google | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |
| 10  | missing, recent  | change 15579 | qualified_call | meta   | **NO**            | ?                      | **NO**               | ?                   | ?                        | **NO**      | ?            |

## First broken handoff, per record

1. `b24b4828-5624-4782-bc36-d25a1c8295a8` (google, click date 2026-11-26): **Appears once**: 2 conversions of this action for one person reach this destination. Reconciliation: passed.
2. `1791` (meta, click date 2026-11-25): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: stage_events: excluded_by_policy correction_candidate.
3. `a213a2ba-7dd9-4bcb-b2bc-613eebce2c64` (meta, click date 2026-11-29): no check failed. Reconciliation: passed.
4. `e66f260f-d7b8-4c8b-8f8e-a3532729c89a` (google, click date 2026-11-26): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
5. `fa6c7bc1-7a5c-4a6b-9481-788d22c44a5d` (google, click date 2026-11-27): no check failed. Reconciliation: passed.
6. `2b472741-dd41-4f1c-b94b-0e8433a9ed3c` (meta, click date 2026-11-28): **Click ID captured**: no meta click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
7. `8c3c80fa-165f-4a0a-bf75-9f7171e01c6f` (google, click date 2026-11-27): no check failed. Reconciliation: passed.
8. `66b46404-8410-4f37-93b3-e4d3068e631c` (google, click date 2026-11-30): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
9. `e7b14d54-d5f7-4ee6-ba12-28e4cdab7de1` (google, click date 2026-11-29): no check failed. Reconciliation: passed.
10. `15579` (meta, click date 2026-11-25): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: stage_events: excluded_by_policy already_counted.

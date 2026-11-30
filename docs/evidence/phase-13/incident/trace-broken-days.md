# Record trace, click dates 2026-11-26 to 2026-11-27

Sampled 10. Available: accepted, recent 0; accepted, old 0; missing, recent 152; missing, old 0.
`?` means the check could not be made; it is not a pass.

| #   | Group           | Record        | Action         | To     | Click ID captured | Kept on the CRM record | Stage met the filter | Action name matches | Time is when it happened | Consent met | Appears once |
| --- | --------------- | ------------- | -------------- | ------ | ----------------- | ---------------------- | -------------------- | ------------------- | ------------------------ | ----------- | ------------ |
| 1   | missing, recent | e15a1b77      | qualified_call | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | **NO**      | yes          |
| 2   | missing, recent | 65e110e5      | qualified_call | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 3   | missing, recent | da8c1ff3      | lead           | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 4   | missing, recent | 2a8a74d0      | lead           | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 5   | missing, recent | change 804075 | sql_accepted   | google | **NO**            | ?                      | **NO**               | ?                   | ?                        | yes         | ?            |
| 6   | missing, recent | 4b867fdb      | mql            | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | **NO**      | yes          |
| 7   | missing, recent | 8766fc60      | mql            | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 8   | missing, recent | 02c9a289      | lead           | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 9   | missing, recent | change 804062 | all            | google | **NO**            | ?                      | **NO**               | ?                   | ?                        | yes         | ?            |
| 10  | missing, recent | 9caf9164      | lead           | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |

## First broken handoff, per record

1. `e15a1b77-9af0-496f-801a-cb2683f731a6` (meta, click date 2026-11-27): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
2. `65e110e5-0a0f-4ce4-a9b1-1066db3e99ec` (google, click date 2026-11-26): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
3. `da8c1ff3-8451-4736-8742-1d7de6db86a5` (google, click date 2026-11-26): **Click ID captured**: no google click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_click_id.
4. `2a8a74d0-5f01-403b-9142-b4289fd01d5e` (meta, click date 2026-11-27): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
5. `804075` (google, click date 2026-11-26): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: stage_events: excluded_by_policy not_a_sales_outcome.
6. `4b867fdb-28fe-407f-94c3-5eaae15d1ac9` (meta, click date 2026-11-26): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
7. `8766fc60-f8fb-4163-991e-91bff5dd41eb` (meta, click date 2026-11-26): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
8. `02c9a289-9693-4634-a5e4-991d14794393` (google, click date 2026-11-27): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
9. `804062` (google, click date 2026-11-27): **Click ID captured**: no google click ID in the form, session, landing URL or CRM. Reconciliation: stage_events: excluded_by_policy correction_candidate.
10. `9caf9164-9a50-4a7b-aff1-a62e6b04317a` (meta, click date 2026-11-27): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.

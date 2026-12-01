# Record trace, click dates 2026-11-25 to 2026-11-30

Sampled 10. Available: accepted, recent 30461; accepted, old 0; missing, recent 80981; missing, old 0.
`?` means the check could not be made; it is not a pass.

| #   | Group            | Record   | Action       | To     | Click ID captured | Kept on the CRM record | Stage met the filter | Action name matches | Time is when it happened | Consent met | Appears once |
| --- | ---------------- | -------- | ------------ | ------ | ----------------- | ---------------------- | -------------------- | ------------------- | ------------------------ | ----------- | ------------ |
| 1   | accepted, recent | 6cbadef6 | admit        | meta   | yes               | ?                      | yes                  | yes                 | yes                      | yes         | yes          |
| 2   | missing, recent  | a8f6040e | verified     | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | **NO**      | yes          |
| 3   | accepted, recent | 4c889df7 | closed_won   | google | yes               | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 4   | missing, recent  | 6976eee8 | mql          | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 5   | accepted, recent | a253bdcf | lead         | google | yes               | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 6   | missing, recent  | 2c2437c9 | mql          | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 7   | accepted, recent | 6eb0ea81 | lead         | google | yes               | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 8   | missing, recent  | 93827476 | lead         | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 9   | accepted, recent | 0a9497a2 | mql          | google | yes               | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 10  | missing, recent  | e2b737de | sql_accepted | google | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |

## First broken handoff, per record

1. `6cbadef6-7e43-4240-bd47-982a277e20ef` (meta, click date 2026-11-30): no check failed. Reconciliation: passed.
2. `a8f6040e-5c27-4637-97a4-d15928255e66` (meta, click date 2026-11-26): **Click ID captured**: no meta click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_click_id.
3. `4c889df7-2701-4eff-8f82-2aea66352ee1` (google, click date 2026-11-29): no check failed. Reconciliation: passed.
4. `6976eee8-1daa-4796-8bed-65e8afa89b31` (meta, click date 2026-11-29): **Click ID captured**: no meta click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
5. `a253bdcf-20de-437e-864d-3910ab2cba29` (google, click date 2026-11-27): no check failed. Reconciliation: passed.
6. `2c2437c9-17e1-4b46-a881-839c0455afbb` (meta, click date 2026-11-26): **Click ID captured**: no meta click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
7. `6eb0ea81-07b1-4bc1-a8e6-5843192203ee` (google, click date 2026-11-30): no check failed. Reconciliation: passed.
8. `93827476-b452-40d9-93a0-694198e42c74` (meta, click date 2026-11-30): **Click ID captured**: no meta click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
9. `0a9497a2-8ce6-4eaf-a2ef-1b57e4435429` (google, click date 2026-11-25): no check failed. Reconciliation: passed.
10. `e2b737de-6c0a-4703-a508-165ea34dd7b3` (google, click date 2026-11-30): **Click ID captured**: no google click ID in the form, session, landing URL. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.

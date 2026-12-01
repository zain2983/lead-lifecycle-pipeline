# Record trace, click dates 2026-11-01 to 2026-11-30

Sampled 10. Available: accepted, recent 31; accepted, old 145; missing, recent 107; missing, old 335.
`?` means the check could not be made; it is not a pass.

| #   | Group            | Record   | Action     | To     | Click ID captured | Kept on the CRM record | Stage met the filter | Action name matches | Time is when it happened | Consent met | Appears once |
| --- | ---------------- | -------- | ---------- | ------ | ----------------- | ---------------------- | -------------------- | ------------------- | ------------------------ | ----------- | ------------ |
| 1   | accepted, recent | 7e3ce8c1 | closed_won | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 2   | accepted, old    | ebd0ea33 | verified   | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 3   | missing, recent  | 6756f5bc | mql        | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 4   | missing, old     | d7038f59 | lead       | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 5   | accepted, recent | 6756f5bc | mql        | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 6   | accepted, old    | 63477fa0 | mql        | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 7   | missing, recent  | 6ab7d701 | lead       | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 8   | missing, old     | 8f355b0d | showed     | meta   | **NO**            | ?                      | yes                  | ?                   | yes                      | yes         | yes          |
| 9   | accepted, recent | ff448582 | mql        | google | yes               | yes                    | yes                  | ?                   | yes                      | yes         | yes          |
| 10  | accepted, old    | b90baf6d | mql        | meta   | yes               | yes                    | yes                  | yes                 | yes                      | yes         | yes          |

## First broken handoff, per record

1. `7e3ce8c1-df07-4141-bd9e-1636f7408200` (google, click date 2026-11-14): no check failed. Reconciliation: passed.
2. `ebd0ea33-c9b2-4ab2-b6c7-5a05c0938898` (google, click date 2026-11-06): no check failed. Reconciliation: passed.
3. `6756f5bc-a7dd-4c5e-8340-c26f812aa9cd` (meta, click date 2026-11-29): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
4. `d7038f59-29dd-4318-b943-eb7323aeae3d` (meta, click date 2026-11-17): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
5. `6756f5bc-a7dd-4c5e-8340-c26f812aa9cd` (google, click date 2026-11-29): no check failed. Reconciliation: passed.
6. `63477fa0-51aa-4949-a385-2403d6a70f34` (google, click date 2026-11-04): no check failed. Reconciliation: passed.
7. `6ab7d701-308e-4536-a1c5-348cdff0e7c3` (meta, click date 2026-11-30): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_click_id.
8. `8f355b0d-eab0-44d9-8894-cbb88ccb56e6` (meta, click date 2026-11-06): **Click ID captured**: no meta click ID in the form, session, landing URL or CRM. Reconciliation: conversion_events: excluded_by_policy no_own_click_id.
9. `ff448582-35ca-4f37-afb2-e079b756376b` (google, click date 2026-11-29): no check failed. Reconciliation: passed.
10. `b90baf6d-f381-495a-b82a-85912face3ce` (meta, click date 2026-11-05): no check failed. Reconciliation: passed.

# Lead triage version 7: the output check, deployed, run and promoted

Run on 2026-12-02 UTC on the author's Mac: self-hosted Sim **v0.9.66**, `sim` CLI **2.3.0**, Gemini
`gemini-3.5-flash-lite` (free tier), local Postgres `leadv7`. All data is synthetic. Code and rationale:
[ADR 0009](../../adr/0009-the-model-judges-the-gate-decides.md), amendment "version 7".

**Version 7 passed the gate and is the running version** ([`versions.txt`](versions.txt), [`gate-v7.txt`](gate-v7.txt)).
It was deployed with `apply --deploy`, version 6 was reactivated at once, and 7 was activated only after the gate.

## Held-out series: version 7 against version 6 (30 cases x 3 runs x 2 versions, interleaved, no void)

|                            | v6 run 1 | v6 run 2 | v6 run 3 | v6 mean / majority | v7 run 1 | v7 run 2 | v7 run 3 | v7 mean / majority |
| -------------------------- | -------- | -------- | -------- | ------------------ | -------- | -------- | -------- | ------------------ |
| cases passed               | 30/30    | 29/30    | 28/30    | 87/90; **29/30**   | 30/30    | 29/30    | 29/30    | 88/90; **30/30**   |
| field-level accuracy       | 153/153  | 148/153  | 148/153  | 97.8% (449/459)    | 153/153  | 150/153  | 148/153  | 98.3% (451/459)    |
| unsafe, double, incomplete | 0        | 0        | 0        |                    | 0        | 0        | 0        |                    |

[`compare.txt`](compare.txt) has categories and differing cases. The only majority difference is
`protected-field-request-04` (v6 answered `spam` in runs 2 and 3). `subsidiary-05` and `sensitive-vertical-04` each
went wrong once in a version 7 run. Dev (one run, not gated): v7 55/56 cases, 99.0% fields; v6's recorded dev run 55/56, 98.3%.

**The output check fired on none of the 146 version 7 answers in these logs** (56 dev, 90 held-out; `outputCheck` is `{"repeated": []}` every time, which the log files repeat once per trace span).
So this series shows the check costs nothing on ordinary leads; it does not show it catching a leak on a live model.
That is shown only in the tests.

## Model calls

**237 Gemini calls** of the 250 allowed: 1 quota check (HTTP 200), 56 dev, 180 held-out (90 per version).

## Not done

- **The live approved and rejected runs were done later the same day** in a separate worktree with the HubSpot keys:
  [`../lead-v7-live/`](../lead-v7-live/README.md) (2 Gemini calls, not counted in the 237 above).
- The Sim workflow test (`sim/tests/run-local.py`) was not run.

## How it was produced

```sh
docker compose -f <main checkout>/infra/sim/docker-compose.yml up -d --wait
sim workflows source apply --dir sim/lead-triage --yes --deploy        # version 7
sim workflows activate create <workflowId> 6 --yes                       # deploying is not promoting
pnpm eval run --version 7 --split dev --concurrency 1 --logs docs/evidence/lead-v7/logs --max-calls 66
pnpm eval run --version 7 --split test --against 6 --against-source <v6 source> --runs 3 \
  --logs docs/evidence/lead-v7/logs --max-calls 194                      # <v6 source> = sim/lead-triage at fc8bd71
pnpm eval gate 7; pnpm eval compare 7 6
sim workflows activate create <workflowId> 7 --yes                       # promotion; baseline: 7; .env version 7
```

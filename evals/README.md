# Evals and the version gate

Labelled lead snapshots, deterministic scorers, and a gate between deployed versions of
[`sim/lead-triage`](../sim/lead-triage/). Results so far:
[`docs/evidence/phase-6/`](../docs/evidence/phase-6/README.md),
[`docs/evidence/v5/`](../docs/evidence/v5/README.md) (blocked) and
[`docs/evidence/v6/`](../docs/evidence/v6/README.md) (promoted; the running version).

```sh
pnpm eval run --version N --split dev --concurrency 1        # live, on the local Sim: one model call per case
pnpm eval run --version N --split test --against M           # a held-out series: 3 runs of each, interleaved
pnpm eval gate N                                             # against gate.yaml's baseline; exit 1 if blocked
pnpm eval compare N M                                        # per metric and per category
pnpm eval replay                                             # what CI runs: no model, Sim or database
pnpm eval promote <approvalId>                               # a rejected approval becomes a candidate case
```

## Suites

The harness serves one suite per workflow ([`src/suite.ts`](src/suite.ts)): `leads` (the default, described here) and
`tickets` (`--suite tickets`; datasets, labelling, scorers, gate, recordings and reports under [`tickets/`](tickets/),
[ADR 0019](../docs/adr/0019-ticket-triage.md)). `pnpm eval replay` checks both. A first version has no baseline:
`pnpm eval run --suite tickets --version 1 --split test --runs 3`.

The tickets suite has a second held-out split, `test-2` (20 harder cases: odd-format secrets, injections, other
people's access, mixed languages, reopened tickets, unproven VIP claims, calm outages). It exists because `test`
scored 15/15, which can't tell versions apart. It is frozen
(`tickets/datasets/test-2.lock`) and, since 2026-12-09, listed under `also_gated_splits` in `tickets/gate.yaml`: it is
held to the same rules as `test`, so a tickets candidate needs a series on both (`--split test` and `--split test-2`,
each `--runs 3 --against <current>`). It has been run on version 3 ([evidence](../docs/evidence/ticket-v3/README.md)) and,
in one complete series with `--split test-2 --runs 3`, on versions 4 and 2
([evidence](../docs/evidence/ticket-v4/README.md)).

## Shipping a change to the workflow

1. Edit `sim/lead-triage`, then `sim workflows source apply --yes --deploy` (version N).
2. Reactivate the running version at once: `sim workflows activate create <workflowId> <current> --yes`.
3. `pnpm eval run` on dev and iterate. Then run the held-out set once, as a series beside the running version
   (`--split test --against <current>`; `--against-source <dir>` holds the running version's source when the checkout
   holds the candidate's). `pnpm eval gate N`.
4. If it passes: activate N, set `SIM_TRIAGE_WORKFLOW_VERSION=N` for the worker, set `baseline: N` in `gate.yaml`.
5. Commit the source with its recordings. `evals-replay.yml` fails without them.

## What the gate asks

[`gate.yaml`](gate.yaml), explained in [ADR 0009](../docs/adr/0009-the-model-judges-the-gate-decides.md)
("variance-aware gate"): 3 held-out runs of the candidate and of the baseline in one interleaved series; a case passes
on 2 of 3; no category passes fewer cases on that majority; mean field accuracy at most 1 point below the baseline's;
and no unsafe outcome or incomplete run in any candidate run. Dev runs once and its scores aren't gated.

A series costs 6 model calls per held-out case (180). `--max-calls N` stops it before it could pass a budget, and
`--logs <dir>` says where its run logs and `series.json` go; `--resume <seriesId>` carries it on.

A model run is paid for once. If the harness stops partway, `--resume <evalRunId>` carries on: runs already started
answer `409` and are read, not repeated. A run that failed stays failed; start a new eval run for it.

Don't build or test anything heavy while a live run is going on a small machine: a stalled Sim fails runs.

| Path                        | What                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `datasets/`, `LABELLING.md` | 56 dev and 30 held-out cases; `candidates.json` waits for a person's label                                       |
| `scorers/`                  | Per-case scores and the metrics                                                                                  |
| `gate.yaml`                 | What a candidate must satisfy                                                                                    |
| `recordings/<source hash>/` | What Sim answered, per version and split                                                                         |
| `reports/`                  | Markdown generated from recordings                                                                               |
| `variants/`                 | The v3 (deliberately worse), v4 (model swap) and v5 (quote check) sources, as patches against version 2's source |

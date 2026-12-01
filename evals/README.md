# Evals and the version gate

Labelled lead snapshots, deterministic scorers, and a gate between deployed versions of
[`sim/lead-triage`](../sim/lead-triage/). Results so far:
[`docs/evidence/phase-6/`](../docs/evidence/phase-6/README.md) and
[`docs/evidence/v5/`](../docs/evidence/v5/README.md) (blocked).

```sh
pnpm eval run --version N --split dev|test --concurrency 1   # live, on the local Sim: one model call per case
pnpm eval gate N                                             # against gate.yaml's baseline; exit 1 if blocked
pnpm eval compare N M                                        # per metric and per category
pnpm eval replay                                             # what CI runs: no model, Sim or database
pnpm eval promote <approvalId>                               # a rejected approval becomes a candidate case
```

## Shipping a change to the workflow

1. Edit `sim/lead-triage`, then `sim workflows source apply --yes --deploy` (version N).
2. Reactivate the running version at once: `sim workflows activate create <workflowId> <current> --yes`.
3. `pnpm eval run` on dev, iterate, then once on test. `pnpm eval gate N`.
4. If it passes: activate N, set `SIM_TRIAGE_WORKFLOW_VERSION=N` for the worker, set `baseline: N` in `gate.yaml`.
5. Commit the source with its recordings. `evals-replay.yml` fails without them.

A model run is paid for once. If the harness stops partway, `--resume <evalRunId>` carries on: runs already started
answer `409` and are read, not repeated. A run that failed stays failed; start a new eval run for it.

Don't build or test anything heavy while a live run is going on a small machine: a stalled Sim fails runs.

| Path                        | What                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `datasets/`, `LABELLING.md` | 56 dev and 30 held-out cases; `candidates.json` waits for a person's label            |
| `scorers/`                  | Per-case scores and the metrics                                                       |
| `gate.yaml`                 | What a candidate must satisfy                                                         |
| `recordings/<source hash>/` | What Sim answered, per version and split                                              |
| `reports/`                  | Markdown generated from recordings                                                    |
| `variants/`                 | The v3 (deliberately worse), v4 (model swap) and v5 (quote check) sources, as patches |

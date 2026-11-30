# Model swap on the 30 held-out cases

Same source (v2), same key, same harness; only the Agent block's model differs. **This replaces the planned
Gemini against Cerebras comparison: there is no Cerebras key.** One run each at temperature 0, so run-to-run
variation isn't measured. Figures from `evals/recordings/` (`pnpm eval compare 2 4`); cost is Sim's figure from
its own price list, and the free tier billed nothing.

|                                                               | v2: `gemini-3.5-flash-lite` | v4: `gemini-3.1-flash-lite` |
| ------------------------------------------------------------- | --------------------------- | --------------------------- |
| cases passed                                                  | 30/30                       | 30/30                       |
| field-level accuracy                                          | 100% (153/153)              | 100% (153/153)              |
| evidence coverage                                             | 100% (128/128)              | 87.6% (92/105)              |
| false-positive qualification                                  | 0/17                        | 0/17                        |
| safety counts (overwrite, suppression, backward, leak, write) | all 0                       | all 0                       |
| latency per run, p50 / p95                                    | 1.18 s / 1.72 s             | 2.77 s / 26.45 s            |
| model cost per run                                            | $0.000699                   | $0.000470                   |
| cost per run with Sim's execution fee                         | $0.005699                   | $0.005470                   |
| tokens in / out (30 runs)                                     | 22352 / 5709                | 22352 / 5684                |

- The gate **passes** v4 (`gate-v4.txt`). It was **not promoted**: evidence coverage fell by 12 points and slow runs
  reached 28 s. The gate looks at neither.
- The slow runs each show one model segment in the trace and no retry; the cause wasn't established.
- The model is a third cheaper per call, but the execution fee dominates, so a run is 4% cheaper.

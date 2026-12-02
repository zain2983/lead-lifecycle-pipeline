# Ticket triage v4: bounds before any scan, split secrets

**Status: built and checked offline; not yet run against the model.** The run (dev, held-out against v2, `test-2` for v4
and v2, gate, promotion only if everything passes) follows; its numbers will be added here from the real runs.

Version 4 ([`sim/ticket-triage-v4`](../../../sim/ticket-triage-v4/)) is version 3 with only `functions/policy.js`
changed. What and why: [ADR 0019](../../adr/0019-ticket-triage.md), amendment "version 4".

| File                                                             | What it is                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`01-offline-check.txt`](01-offline-check.txt)                   | Output of `scripts/offline-check.mjs`: 349 recorded answers through v4 (identical to v3 on 289 of dev and held-out; on `test-2` one difference, the recorded leak now held back), the seven new dev cases through v2, v3 and v4. No model call. |
| [`scripts/offline-check.mjs`](scripts/offline-check.mjs)         | How it was produced: `node docs/evidence/ticket-v4/scripts/offline-check.mjs`. The raw answers of the earlier series were not kept, so each is rebuilt from its recorded proposal. `test-2` case text is not printed.                           |
| [`../ticket-v3/10-ci-timing.txt`](../ticket-v3/10-ci-timing.txt) | v3's wall-clock times on CI (PR #54's failed run), kept as a measurement instead of an asserted budget.                                                                                                                                         |

Dev cases `split-01` to `split-07` (five hide a secret in pieces, two are look-alikes) were written and labelled before
any model run ([`LABELLING.md`](../../../evals/tickets/datasets/LABELLING.md)); `test-2` was not read to design the check.

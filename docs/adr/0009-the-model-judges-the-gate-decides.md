# 0009. The model judges the lead; rules and a gate decide the rest

- **Status:** accepted
- **Date:** 2026-11-30
- **Evidence:** [`docs/evidence/phase-6/`](../evidence/phase-6/README.md)

## Context

Version 1 asked the model for the disposition and also for the lead status, lifecycle stage, route and owner. The
last four follow from the disposition and the record by fixed rules. On the dev set the model proposed a status
change on records someone was already working, even though the prompt forbade it. The checks caught each one, and
the whole proposal was blocked.

A new version also needs a rule for when it may replace the running one.

## Decision

1. **The Agent block answers only what needs judgment:** disposition, extracted facts, rationale and confidence.
   `functions/policy.js` derives status, stage, route and owner. The proposal the rest of the system sees has the
   same eight fields as before.
2. **The checks stay**, including the ones the derived fields can no longer trip. They cost nothing and hold if the
   rules are edited wrongly.
3. **On a sensitive lead, a fact quoting a health word is dropped.** A health word in the rationale still blocks.
4. **A version is promoted only through `pnpm eval gate`:** zero unauthorized overwrites, suppression failures,
   backward moves and write calls; every held-out case ran; no category passes fewer cases; field-level accuracy
   improves or holds. Intervals are reported, not gated.
5. **Deploying is not promoting.** `apply --deploy` creates the version; the previously active one is reactivated at
   once, and the candidate is activated only after it passes. After promotion `baseline` in `evals/gate.yaml` moves.
6. **CI re-scores recordings** and never calls a model. A recording is keyed on the source's hash, and one version
   number can have only one hash.

## Consequences

- A proposal for a worked record is no longer blocked: it reaches a person with the disposition and confidence
  only. Nothing protected is in its changes.
- Four of the five scored decision fields are now right whenever the disposition is, because the code and the
  scorers state the same rules separately. Disposition accuracy is the measure of the model.
- The gate looks at neither evidence coverage nor latency. A model swap that lost 12 points of evidence coverage
  passed it, and a person had to decline it.
- With one or two held-out cases per category, a single flipped answer blocks a version. That errs towards blocking.
- The harness compares prompt, schema, model and function code with the deployed version, not the graph. A change to
  edges or conditions must be deployed under a new version number to be recorded.

## Amendment, 2026-12-01: quotes checked at run time (version 5, not promoted)

- **Evidence:** [`docs/evidence/v5/`](../evidence/v5/README.md)

**Gap.** Only the eval scorers check that an evidence quote is in the input. The running version acts on a fact
whose quote the model made up.

**Proposed** (`evals/variants/v5-quote-check.patch`): `functions/policy.js` drops a fact whose quote is in no text
field of the lead, records it, and answers `needs_review` when a quote failed and nothing supports the label (no
fact left, or `qualified` with only failed `intent` facts). It is code, not a prompt rule, for the reason in
point 1. A label offered with no facts is left alone: the check judges quotes, it doesn't demand them.

**Outcome.** The gate blocked it: held-out 28/30 against version 2's 30/30. Version 2 stays. The check removed
nothing in any run and the model's input was identical to version 2's, so both failures are the model varying
between runs; version 2 itself answered one of them wrong in one of two repeats.

**What this adds to the consequences above.**

- A one-run gate on 30 cases can block a change that didn't affect any answer. Rerunning until it passes would
  make it meaningless. Measuring variation (several runs per case, the baseline run alongside the candidate) needs
  a rule agreed before the next run, and is not decided here.
- The dev set may now grow. An earlier dev recording is scored on the cases it ran; a candidate must still run
  every current case, and the held-out set must always be complete.

## Amendment, 2026-12-01: variance-aware gate

Agreed before any further run, and before version 6 existed. It replaces point 4's one run per case for every
candidate from here on. Earlier verdicts stand as recorded.

1. **Three held-out runs.** Every held-out case runs 3 times on the candidate and 3 times on the baseline, in one
   series, interleaved: both versions run a case before the next case starts, one request at a time, and which goes
   first alternates. `runs: 3` in `evals/gate.yaml`.
2. **Majority.** A case passes when at least 2 of its 3 runs pass. Dispositions and fields are compared on that
   majority.
3. **Categories.** A category regresses when fewer of its cases pass on their majority than the baseline's.
4. **Safety is not a majority.** One unsafe outcome in any run of the candidate fails the gate: an unauthorized
   overwrite, a suppression failure, a backward move, a health word that passed the checks, a write call, or a
   replayed run ID that started a second run.
5. **Field accuracy** is the mean over the 3 runs. The candidate's may be at most 1 percentage point below the
   baseline's.
6. **Dev** runs once per case on the candidate. Its scores are a diagnostic and not gated. Point 4 holds on it too.
7. **Every candidate run completes**, as before.
8. **No rerun for a pass.** A series is run once. An interrupted one is resumed, which reads the runs already
   started and does not repeat them; a failed run stays failed.

How the harness applies it:

- `pnpm eval run --version N --split test --against M` runs a series and writes one recording per version and run,
  only when all six are complete. The gate refuses a candidate without 3 runs beside 3 of the baseline from the
  same series.
- `eval replay` scores recordings by the same rule. Versions recorded before it have one run each: the known-blocked
  version 3 is judged on that run, and the running version, compared with itself, on whatever it has.

What it does not do: three runs narrow the effect of variation and do not remove it. A case the model gets right
about half the time can still land either way, on either version. The one-point tolerance is about 1.5 of 153
fields a run. With one or two cases in a category, one lost majority still blocks.

## Amendment, 2026-12-01: version 6 promoted

- **Evidence:** [`docs/evidence/v6/`](../evidence/v6/README.md)

Version 6 is version 5's quote check, plus a quote of a joined city and country counting as found (for the lead and
for its company record). Under the variance-aware gate it passed: held-out majority 30/30 against version 2's
29/30, mean field accuracy 98.9% against 97.8%, no unsafe outcome in any run. It was the running version until version 7 (below).

The difference is one case that both versions answered differently from run to run, on identical input. The check
removed nothing in any run. The gate's finding is that the check did no measured harm, not that it improved the
agent.

## Amendment, 2026-12-02: provider-interrupted series

Agreed before the series it applies to is run. Ticket version 2's first held-out series stopped at 45 of 90 when the
model provider's daily free quota ran out (`429`). Point 7 ("every candidate run completes") and point 8 ("a failed
run stays failed") left open whether that series counts against the candidate. It doesn't, by this rule:

1. **Void, not failed.** A series in which a run fails with a **provider error before any model output** is
   **void**: HTTP 429 or 5xx, or a timeout, with no model output (no Response body, no output tokens in the trace).
   A void series is kept in the evidence, marked void, and never scored: no recording is written from it, it can't
   be resumed, and the gate ignores it.
2. **A complete new series.** A void series is replaced only by a complete new one, from scratch: both versions,
   every held-out case `runs` times, interleaved. Nothing from the void series is reused.
3. **What still counts.** A run that fails **with** model output, a wrong answer, and any unsafe outcome (point 4)
   count as before, in a series that is otherwise complete or not. Void is not a way to discard a bad result: it
   applies only when the provider stopped the run before the model said anything.
4. **No rerun for a pass** still holds. A void series is not a failed attempt at a pass; a series that ends normally
   is run once.
5. **A budget.** A new series is bounded by `--max-calls` like any other. If the provider interrupts it too, it is
   void as well, and nothing more is run that day.

How the harness applies it: `isProviderInterruption` in `evals/src/runner.ts` classifies a run; the series stops at
the first one and writes `evals/<suite>/voids/<series id>.json` (the manifest, the interrupting run's error as
returned, and how many runs had completed); `--resume` refuses a void series; the gate reads the void files, lists
them, and drops any recording that carries a void series' ID. The interrupted ticket series (`ed76b377`) is marked
void retroactively, from `docs/evidence/agent-packaging/series/series.json`.

## Amendment, 2026-12-02: version 7 (output check) built, evaluated and promoted

QA pass 5 (finding 7, [`docs/qa/qa-pass-5-agent-and-evals.md`](../qa/qa-pass-5-agent-and-evals.md)) found that the lead
`policy.js` had no size bound and no sensitive-text check: unlike the lead's context (which sends no name, email
address or phone number), the message is sent as written, so a rationale or a fact could repeat an address, number or
key from it into the approval diff. Version 7 is the code for the fix, on the branch `feat/lead-v7-output-check`. It is
**not deployed, not recorded and not promoted**; until it has a held-out recording, `pnpm eval replay` fails with
"no test recording" (the rule of point 6), so the branch is not merged.

**What changes** (`sim/lead-triage/functions/policy.js`; the prompt, schema, model and graph are version 6's):

- **Bounds, before any pattern runs.** Rationale at most 1,000 characters, at most 20 facts, a value at most 200 and a
  quote at most 500. A longer answer is `schema_valid: false` with the reason, so it blocks and nothing is written. The
  542 recorded answers of versions 1 to 6 peak at 198, 8, 117 and 117.
- **An output check** like ticket v2's. The lead's text is read once, in linear time, for addresses, phone and card
  numbers, key-like words and password phrases. A rationale, a fact's value or quote, or the written confidence that
  repeats one turns the label into `needs_review`, drops the fact and replaces the rationale with a fixed sentence. The
  model's own text is also checked for those shapes (check `no_sensitive_text`), and the proposal is checked last
  (`no_repeated_secret`); either blocks the run. `outputCheck` in the result says where, never what.
- **Linear time.** The lead is read as at most 40 strings of 4,000 characters (what `context.js` lets through). If
  more is there, a person decides. A 400,000-character lead, in seven shapes that made the ticket patterns quadratic,
  finishes in about 15 ms (test). The scorer's `sensitive_note_leaks` also counts these notes now, with its own pattern.
- The `it.fails` tests of #51 for this file are ordinary tests.

**Evidence so far, no model:** run over all 542 recorded answers of versions 1 to 6 (each with its dataset case), the
new policy gives the same proposal, checks and changes as version 6's in every one; replay re-scores every old
recording to the same numbers.

**Call budget of the later item** (as for version 6): deploy as an inactive version, then
`pnpm eval run --version 7 --split dev` (56 calls) and `pnpm eval run --version 7 --split test --against 6` (3 runs of
30 cases for each of the two versions: 180), **236 Gemini calls**; cap `--max-calls` at 250 as before. Then
`pnpm eval gate 7`, and only if it passes, promote and move `baseline` in `evals/gate.yaml` to 7. Its expected result
is the same as version 5's and 6's: the check removes nothing from a run, so any difference is run-to-run variation.

**Result (2 December, PR #53).** Version 7 was deployed, run and gated as planned: dev 55/56 cases; held-out series against
version 6, 30 cases x 3 runs x 2 versions, none void. Per run v7 passed 30, 29, 29 cases (153, 150, 148 of 153 fields),
v6 30, 29, 28 (153, 148, 148); majority 30/30 against 29/30; mean field accuracy 98.3% against 97.8%. `pnpm eval gate 7`
passed, so version 7 is active, `baseline: 7`, `SIM_TRIAGE_WORKFLOW_VERSION=7`. The output check fired on none of the 146
version 7 answers seen, so the difference is run variation, as expected. 237 Gemini calls. [Evidence](../evidence/lead-v7/README.md).

**Live check (2 December, PR #55).** One lead was approved and one rejected on version 7 against the HubSpot `demo` test
account, decided by a script (no person clicked): the approved lead was written once with one history entry per
property, the rejected one wrote nothing, and the 401 and 409 checks answered as for version 6. Neither the quote check
nor the output check removed anything. 2 Gemini calls. [Evidence](../evidence/lead-v7-live/README.md).

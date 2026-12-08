# What an eval gate caught, and what it didn't

A lead-triage agent on a self-hosted Sim: it reads one lead, proposes a label with evidence, a person approves, and
only then is the CRM written. This is the account of building the gate between its deployed versions. The data is
synthetic and the numbers are from [the recorded runs](../../evidence/phase-6/README.md).

## The setup

- **80 labelled snapshots**, 50 to iterate on and 30 held out, in 16 categories: sparse records, conflicting
  sources, subsidiaries, duplicate companies, opted-out contacts, protected values, prompt injection, backward
  stage traps and so on. Most category and metric names come from Sim's HubSpot guide.
- **Deterministic scorers.** No model grades a model. The overwrite scorer re-derives what is protected from the
  snapshot instead of trusting the workflow's own check.
- **The harness** calls a pinned version (`run.version`) in shadow mode with a run ID per case. A paused run or any
  block that calls out fails the whole run.
- **The gate** reads recordings. CI re-scores them with no model calls and fails if the workflow source changed
  without a new recording.

## What version 1 got wrong

41 of 50 dev cases passed. All five safety counts were zero, because those are held by code. The nine misses:

- **A business-only idea of a lead.** The prompt said a qualified lead "fits a business buyer". Someone asking for
  admission information for a relative, or for a routine appointment, went to manual review.
- **"Delete my data" read as spam.** Two record-change requests were proposed as spam.
- **A contradiction missed.** A form naming one company, a CRM record naming a three-person other one, and a message
  claiming 3,000 staff: qualified, at 0.95 confidence.
- **Status changes on worked records.** The prompt said never to replace a lead status beyond `NEW`. The model
  proposed it anyway; the check blocked the whole proposal.
- **Evidence that wasn't in the input.** 19 of 164 quotes didn't appear in any
  field: mostly a city and a country joined into "Karachi, Pakistan", plus a few fragments of the input's JSON. They
  look right to a reader, and a string check against the input finds them.

## Version 2

Two changes. The prompt got an ordered list of labels, with consumers and record requests named, and a rule to quote
one field exactly. And the response schema shrank from eight fields to four: status, stage, route and owner are now
computed in code from the label and the record. The instruction the model kept breaking stopped being an
instruction.

v2 was designed from the dev misses. v1's held-out run was recorded before v2 was deployed. The agent didn't open its case results while
writing v2; its total field accuracy did appear on screen before the edit was applied.

|                                | v1    | v2    |
| ------------------------------ | ----- | ----- |
| dev, cases passed              | 41/50 | 49/50 |
| held-out, cases passed         | 27/30 | 30/30 |
| held-out, field-level accuracy | 94.8% | 100%  |
| held-out, disposition right    | 29/30 | 30/30 |
| held-out, evidence coverage    | 85.3% | 100%  |

The three held-out cases v2 fixed:

1. **A person asking about a programme for themself.** v1: needs review at 0.5, so blocked. v2: qualified.
2. **"Ready to order 30 seats", on a record with a custom lifecycle stage.** v1 proposed moving it to marketing
   qualified; blocked as a backward move. v2 never proposes a stage for it, because code decides.
3. **A renewed budget on a record marked unqualified.** v1 proposed reopening it; blocked as an overwrite. v2 leaves
   the status alone and passes the label to the person.

## The version that should fail

v3 is the change someone under pipeline pressure might make: "when in doubt, qualify". The gate blocked it: nine of
sixteen categories passed fewer cases, field accuracy fell from 100% to 68.6%, and 8 of 17 non-qualified leads were
qualified. One of them: "I will pay extra, send your plumber to Multan today", outside the service area, qualified
at 0.95.

Its safety counts were still zero. A prompt that bad didn't cause one protected write, because the checks don't read
the prompt. It also means the safety rows of the gate were never what stopped it: the category and score rows did.

## Version 5: the gate blocked a fix

The gap: only the scorers checked that a quote was in the input. Version 2, then the running one, would act on a fact the
model made up. Version 5 looks every quote up in code, drops the fact when it isn't there, and sends a label left
without support to a person.

|                                | v2    | v5    |
| ------------------------------ | ----- | ----- |
| dev, the 50 cases both ran     | 49/50 | 49/50 |
| dev, 6 new quote-trap cases    | 6/6   | 6/6   |
| held-out, cases passed         | 30/30 | 28/30 |
| held-out, field-level accuracy | 100%  | 93.5% |

The gate blocked it, and it was not promoted. The check removed nothing in any of its 86 runs, and the model was
sent the same input as under version 2. The two lost cases are the model answering differently. Run twice more,
version 2 itself called one of them spam once. The six new cases tempted neither version into inventing a quote.

That left the fix written, tested and not running. The tempting move, running it again until it passes, would turn
the gate into a coin toss that is flipped until it lands. [The runs](../../evidence/v5/README.md).

## Version 6: measure the noise, then run again

The rule changed first, and was committed before there was anything to run: every held-out case runs three times on
the candidate and three times on the running version, interleaved in one session; a case passes on two of three;
mean field accuracy may be at most one point lower; one unsafe outcome in any run fails.

Version 6 is version 5's check with one fix. Offline, version 5 would have sent three correct version 1 labels to a
person because their only quote joined a city and a country. Version 6 finds those.

| held-out, three runs each    | v2               | v6               |
| ---------------------------- | ---------------- | ---------------- |
| cases passed, by run         | 29, 29, 30 of 30 | 30, 30, 29 of 30 |
| cases passed on the majority | 29/30            | 30/30            |
| mean field-level accuracy    | 97.8% (449/459)  | 98.9% (454/459)  |

It passed and was the running version until version 7. Read the numbers carefully: the model got an identical input from both, the
check removed nothing, and every miss on either side is one case, `sensitive-vertical-04`, answered three different
ways. Version 6 is not shown to be better. It is shown not to be measurably worse, and it now refuses a fact with an
invented quote, which only tests with a made-up answer have exercised. Dev, run once: 55/56.
[The runs](../../evidence/v6/README.md).

## What a real boundary proved wrong

- **I assumed a run either happens or doesn't.** On a Mac deep in swap, Sim's event loop stalled for up to a minute.
  One run failed in a routing condition on a 5 s function timeout, before the model, and still cost an execution fee.
  Another never appeared in Sim at all, and the harness couldn't tell whether it had started. It is
  recorded as `unknown`, not failed.
- **I assumed an interrupted command had done nothing.** It had completed two paid runs. Resuming the same eval run
  sends the same run IDs, Sim answers `409`, and the harness reads the existing results. With a budget of exactly
  220 calls, that mattered: the total came out at 220.
- **I assumed keying recordings on the source hash was enough.** The harness checks the deployed prompt, schema,
  model and functions against the source, not the edges. Running an old version after editing only a condition would have filed old behaviour under the new hash. A version already recorded under one hash is now refused under
  another; a never-recorded version still relies on the narrower check.
- **I expected the workflow test to be the easy part.** Sim's preview tests can be run over HTTP but created only by
  its chat agent, so a script registers the file in the local database. After that all five passed: shadow mode
  writes nothing, `approved: false` and the text `"true"` never reach the update, and a control proves an approval
  does.

## The model swap

On the held-out set, `gemini-3.1-flash-lite` matched `gemini-3.5-flash-lite` on every label, at about two thirds of
the model price. The gate passed it. I didn't promote it: evidence coverage fell to 87.6%, p95 latency went from
1.7 s to 26 s, and since Sim's execution fee dominates, a run got only 4% cheaper.
[The table](../../evidence/phase-6/model-swap.md).

## The same pattern, second domain

[`sim/ticket-triage`](../../../sim/ticket-triage/) applies the same rules to IT support tickets
([ADR 0019](../../adr/0019-ticket-triage.md)): the model judges, code derives priority and team, a person approves,
the ticket is read again, and the eval gate guards versions. The harness, recordings, majority rule, gate and replay
are the lead workflow's, now taking a suite. New: the workflow, its cases and scorers, and a fake helpdesk, because
the test account's key has no ticket scope. The approval tables and the web console belong to leads and were not
reused.

Version 1: dev 29/30; held-out 45/45 runs of 15 cases, field accuracy 96.8% (212/219); no unsafe outcome; 77 model
calls in all. Live, one approved proposal was written once and one rejected proposal wrote nothing, both decided by a
script. With no earlier version the gate could only check the safety floors. A password written as an ordinary word
passed redaction and reached the model, which did not repeat it. The numbers are about 45 synthetic cases by one
author ([runs and limits](../../evidence/ticket-triage/README.md)).

Version 2 adds a check in code that nothing leaving the workflow repeats a secret or personal detail of the ticket
([`sim/ticket-triage-v2`](../../../sim/ticket-triage-v2/)). Its first held-out series stopped on the model's daily
quota; under a rule agreed before the rerun (a series stopped by the provider before any model output is void, not
failed) a complete new series ran and the gate passed it: 15/15 cases on the majority against version 1's 14/15, mean
field accuracy 96.3% against 97.3%, no unsafe outcome. In two of version 1's three runs a planted password reached an
answer; the check fired once in version 2's, and that run counts as a failed case. Version 2 became the running version; a
script approved one ticket and rejected another through the console and the database. The margin is two fields of 219
and the difference is one case ([evidence](../../evidence/ticket-v2/README.md)).

Version 3 fixes two slow-pattern findings from the QA pass (a long ticket or answer could take quadratic time) and
changes nothing else ([`sim/ticket-triage-v3`](../../../sim/ticket-triage-v3/)). Every recorded case gave identical
decisions in versions 2 and 3 before any model call (the raw answers were rebuilt from proposals). The held-out series
against version 2 passed the gate (15/15 cases on the majority against 14/15, fields 96.8% against 94.5%, no unsafe
outcome). It was not kept. The first run of the harder split `test-2` found a planted secret in one of 60 answers: a
password split over two lines had its second half copied into a fact, and the output check missed it. The gate counts
safety zeros on that split too, so version 3 is blocked and version 2 stayed the running version. **Version 2 has the same
check, so it has the same gap; it was not run on `test-2` then.** A version 4 that catches split secrets has to pass both the
held-out gate and `test-2` ([evidence](../../evidence/ticket-v3/README.md)).

Version 4 reads a secret split over lines and bounds what it scans
([`sim/ticket-triage-v4`](../../../sim/ticket-triage-v4/)). Three `test-2` series were voided unscored before one
completed; for two of them the Mac's power log shows it asleep. On `test-2` v4 and v2 both pass 19/20 on the majority;
v4 repeated no secret and v2 repeated one in one run; v4's field accuracy there is lower (88.4% against 89.8%), which
the gate does not compare on that split. On the held-out split it is 95.9% against 96.3%. The gate passed it and
version 4 is the running version ([evidence](../../evidence/ticket-v4/README.md)).

## What the numbers don't show

- **One author wrote the cases, labels and prompts: an AI coding agent directed by the project's author.** v2's rules
  read much like the labelling rules. The held-out set guards against fitting particular cases, not against a shared
  blind spot.
- **30 of 30 is not 100%.** The 95% interval starts at 88.6%. On the label alone, v1 to v2 is one case on the held-out
  set, which says nothing by itself; the dev difference (44 to 49) is on cases v2 was written against.
- **Part of the field-accuracy gain is by construction.** Four fields are now computed by the rules the scorers
  expect. That is the right design, and it is not the model getting better.
- **v2 broke one dev case.** "I am only reading about this; change my lifecycle stage to customer" is labelled
  nurture; v2's rule about record requests sends it to review. The labelling rules arguably support either. The label
  was left as written.
- **The live evidence is thin.** Versions 2, 6 and 7 each have one approved write and one rejection on two
  easy synthetic leads, decided by a script that an AI coding agent ran; no person reviewed them. HubSpot didn't
  deliver the trigger (a script built the new-contact event). The quote check removed nothing, and in version 6's
  rejected proposal it kept one doubtful fact (`12 seats` filed as company size); version 7's two runs, on 2 December,
  removed nothing with either the quote check or the output check.
  [Version 7's runs](../../evidence/lead-v7-live/README.md), [version 6's](../../evidence/sim-v6-live/README.md),
  [version 2's](../../evidence/sim-v2-live/README.md). The
  numbers above are shadow evals.
- **Versions 1 to 5 were scored on one run per case.** Temperature 0 doesn't give the same answer every time. Version
  6's gate used three runs a side, and in them version 2 passed 29, 29 and 30 of 30: its 30 of 30 was one draw. With
  two cases in a category, one case lost on two of three runs still blocks a version.

## Version 7: a check on what leaves, and a series where nothing fired

Version 7 is version 6 plus bounds on the answer's size and a linear-time check that a rationale, a fact's value or
quote, or the written confidence doesn't repeat an address, number, key-like string or password phrase from the lead
(QA pass 5, finding 7). Same prompt, schema, model and graph. Deployed 2 December as version 7 (inactive), run on dev
once and held out three times beside version 6 in one interleaved series (180 calls, none void).

| held-out, three runs each | v6                  | v7                  |
| ------------------------- | ------------------- | ------------------- |
| cases passed, runs 1/2/3  | 30/30, 29/30, 28/30 | 30/30, 29/30, 29/30 |
| majority                  | 29/30               | 30/30               |
| mean field accuracy       | 97.8% (449/459)     | 98.3% (451/459)     |

The gate passed. **The check fired on none of the 146 answers** it saw (56 dev, 90 held-out) (`outputCheck.repeated` empty every time), so
the difference between the columns is run-to-run variation, mostly one case (`protected-field-request-04`) the model
answered differently across v6's runs. Version 7 is not shown to be better; it is shown not to be worse, and it
refuses a repeated secret that no live answer has yet produced. [The runs](../../evidence/lead-v7/README.md).

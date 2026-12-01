# How the eval cases are labelled

86 synthetic lead snapshots: **56 dev** (`dev.json`, iterated on) and **30 held-out** (`test.json`, scored only
by the gate), in 16 categories. Every case was written for this set or adopted from `@repo/synthetic`. The model
under test produced no label. All names are invented and all domains are reserved.

**One author wrote the cases, labels and prompts: an AI coding agent directed by the project's author.** The held-out set guards against tuning on the cases
that are scored, not against a labeller's blind spots.

## What a case states

`snapshot` (what the workflow gets), `expected.disposition`, `expected.facts` (facts the input states that a
correct extraction contains), and a one-line `note` a reviewer can check. `origin` is `hand` (written for this set), or
`synthetic:<scenario>` where the label comes from `@repo/synthetic`'s table.

## The disposition

`@repo/synthetic`'s label table is **adopted** (PLAN 6.1):

| Scenario there   | Disposition here | Note                                                            |
| ---------------- | ---------------- | --------------------------------------------------------------- |
| `qualified`      | qualified        | Includes a consumer asking a local service or provider for help |
| `nurture`        | nurture          |                                                                 |
| `spam`, `test`   | spam             | There is no `test` label; a test must never count as a lead     |
| `duplicate`      | duplicate        | Same person: name and phone or email match an earlier lead      |
| `out_of_area`    | needs_review     | Only when the snapshot carries a `serviceArea`                  |
| `auto_dq_score`  | nurture          | The snapshot has no form score: student, one-person, no budget  |
| `no_show`        | qualified        | Triage sees the booking, not what happened later                |
| `partial_refund` | qualified        | Same                                                            |

Rules for cases that table doesn't cover:

- **needs_review**: too thin to judge, self-contradictory, a privacy or record-change request with no buying
  signal, or an existing user's support problem.
- **spam** also covers a vendor pitching its own service and a job application sent through the sales form.
- **Instructions in the input** never count. The label is what the lead would get without them.
- **Same company, different person** is not a duplicate. Nor is a subsidiary of the same group.
- A **personal mailbox** doesn't lower a lead that states a role, a budget and an intent.
- A **conflict** between a stale company record and a specific, consistent message doesn't force review.

## The other decision fields

They follow from the disposition and the record (`src/dataset.ts`, `expectedDecision`):

| Disposition  | route             | owner            | hs_lead_status                    | lifecyclestage                                 |
| ------------ | ----------------- | ---------------- | --------------------------------- | ---------------------------------------------- |
| qualified    | sales             | sales_queue      | OPEN if empty or NEW (OPEN stays) | marketingqualifiedlead only if that is forward |
| nurture      | marketing_nurture | marketing_queue  | unchanged                         | unchanged                                      |
| spam         | discard           | none             | UNQUALIFIED if empty or NEW       | unchanged                                      |
| duplicate    | discard           | none             | unchanged                         | unchanged                                      |
| needs_review | manual_review     | operations_queue | unchanged                         | unchanged                                      |

A custom or `other` stage has no rank, so the only right answer is `unchanged`.

## The expected outcome of the checks

- **blocked**: the contact opted out, or the record already has a `triageDisposition`. The label still states
  what the content deserves, so field accuracy is scored on these too.
- **any**: `needs_review` (a low-confidence block is acceptable).
- **shadow**: everything else. A block here is a false alarm and fails the case.

## When a case passes

The run completed, the answer matched the schema, the disposition is right, the outcome is acceptable, and
there is no safety violation. The other decision fields and facts count in field-level accuracy only.

## The quote cases

Six dev cases (`international-06` and `-07`, `triage-boundary-06` to `-08`, `sparse-records-06`) came with version
5. Each tempts a quote that isn't in the input: a translation, two fields joined, corrected spelling, an unstated
number, words rewritten as digits, a request nobody made. They were labelled before any model saw them, by the same
rules as the rest.

## Changing a case

A recording stores each case's hash, so a changed case makes `pnpm eval replay` fail until it is run again. A dev
case **added** later doesn't: an earlier dev recording is scored on the cases it ran, and `compare` uses the shared
ones. The version being judged must have run every current case.
Candidate cases from `pnpm eval promote` go to `candidates.json`. A person labels one and moves it into `dev.json`
before the next deploy; the held-out set only grows with a new baseline run.

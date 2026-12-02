# QA pass 5 (agent and evals), 2026-12-02

Scope: "the model proposes, code decides, a person approves", and whether the eval harness can be fooled. Read:
`packages/agent-runtime`, `evals/` (src, scorers, gate, replay), `sim/lead-triage` and `sim/ticket-triage` (sources),
the approval store, the console and `/api/sim/approvals` routes, the worker's approval loop. No Gemini call, Sim not
started: model answers are hand-built and run through the real `policy.js`/`context.js` files. Out of scope (the ticket
v2 rerun owns them): `sim/ticket-triage-v2/`, `evals/tickets/recordings/`, `evals/tickets/datasets/`. Passes 2 and 3 were
not redone.

## Fixed (each test failed before its fix)

| #   | Severity | Where                                                | What was wrong                                                                                                                                                                                                                                                                                                                                           | Test                                                                                                       |
| --- | -------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | medium   | `evals/src/gate.ts`, `record.ts` (`unobservedCases`) | **Missing evidence read as a pass.** A candidate whose runs all had `replay: null` (the same-ID replay never checked) showed "zero double_runs: 0"; one whose Sim log never arrived showed "zero write_calls: 0" (`traceFacts` defaults to `[]`). The gate now blocks on "every case was observed" for the candidate, the baseline and report-only runs. | `evals/test/integrity.test.ts`: replay null, no trace, dev/report-only; the fully observed control passes. |
| 2   | medium   | `agent-runtime/src/store.ts` `recordPendingApproval` | A notification that arrived **after the run had ended** (a late retry) created a pending approval nobody can act on: the console listed it as waiting for ever. It now answers `mismatch: the run has ended` (409 on the web route, as for another workflow).                                                                                            | `apps/worker/test/approval-races.test.ts` › "a late notification for a run that already ended…"            |
| 3   | low      | `evals/src/replay.ts`, `record.ts` (`foreignCases`)  | A recording relabelled as another version, or with cases lifted from another run, still passed replay: nothing tied a case to its recording. Run IDs are `eval_<evalRunId>_<key>_v<version>`; replay now checks every case's ID against its own recording's meta.                                                                                        | `integrity.test.ts` › "relabelled as another version, or with cases from another run".                     |
| 4   | low      | `evals/src/replay.ts`, `cli.ts`                      | `meta.model` was a free label. For the recording of the checked-out source it must now equal the model `workflow.ts` names (`replay`'s `currentModel`; the CLI passes it).                                                                                                                                                                               | `integrity.test.ts` › "names another model".                                                               |

## Checked and held (tests added where one was missing)

- **Hostile model answers** (`packages/agent-runtime/test/hostile-output.test.ts`, 60+ cases through the real `policy.js` of both
  workflows): extra keys (`lifecyclestage`, `hs_lead_status`, `owner`, `status`, `requester`…) never reach the proposal,
  which is rebuilt from four (lead) or seven (ticket) answer fields; an unknown or wrong-case enum value, string, NaN,
  infinite, negative or null confidence, non-list `extracted`, extra keys or wrong types inside a fact, `null` facts and a
  `__proto__` key all block as `schema_valid` with no proposal and no changes; a stage is never moved backwards or
  from an unranked stage; a person's value is never replaced; a ticket reply that repeats an email, phone number, password,
  link, asks for a code or promises to close is withheld; a ticket rationale that repeats a secret is blanked and blocks;
  a fact whose value repeats an email is dropped.
- **Another subject's ID:** `recordPendingApproval` refuses a notification naming another workflow or another contact
  or ticket (409, stores nothing); `recheck.js` writes nothing when the re-read record isn't the proposed one.
- **Approvals** (`approval-races.test.ts`, real Postgres, fake Sim): approve then approve, approve after reject (Sim resumed
  once, `approved: false`); a replayed or altered notification returns the existing row and never reopens or replaces a
  decision; a decision after Sim cancelled the run resumes nothing and writes nothing; a decision for run A resumes only
  run A; a `written` answer after a rejection sets no disposition.
- **Scorers** on `null`, `undefined`, `{}`, `[]`, a string, a number, a null proposal and extra proposal fields never pass
  a case, and a run with no output counts in the denominator.
- **Replay on an empty or partial store:** no recording of the current source fails ("changed since the last eval"); a
  held-out recording missing a case or with a changed case fails (`staleCases`); one version under two source hashes fails.
- **Sim sources:** no secret, key or local path in `sim/*/workflow.ts` or `functions/` (secrets are `env.*` and
  `{{…}}` placeholders); every retry is bounded (`maxTries: 3`); the helpdesk write has none. The pause cannot be
  skipped: only an exact `mode === 'propose'` reaches the Human block, and only `approved === true` (a boolean) reaches a
  re-read and a write (`"true"` or a missing field is the rejection path); the write is preceded by `recheck.js`.

## Listed, not fixed

_Update 2026-12-02: finding 7 is fixed in lead triage version 7, which passed its held-out gate, was promoted (PR #53) and was checked live (PR #55); see ADR 0009's last amendment._

Fixing 5 to 7 changes a workflow's source hash, so CI replay would fail until the new version has a recorded eval
(Gemini and Sim), which this pass may not run. Each has an `it.fails` test that passes while the gap exists and turns red
when it is closed (then remove `.fails`).

| #   | Severity | Finding                                                                                                                                                                                                                                                                                                                                                                                                | Recommendation                                                                                                                                                                                            |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5   | medium   | `sim/ticket-triage/functions/context.js`: `redact()` runs over the **whole** body, then `.slice(0, 4000)`. Its unanchored `[A-Za-z0-9._%+-]+@` (and the credential pattern) is quadratic: 40,000 characters take about 4 s, 400,000 about 7 min. The body is attacker-controlled. The fake helpdesk caps it at 4,000 and a Sim key is needed for a direct run, so it is bounded on the live path only. | Slice to 4,000 (and subject to 200) **before** redacting; same for `possibleDuplicates`. Add a bounded-time test. Apply to ticket v2 too (its `context.js` was not read: out of scope).                   |
| 6   | low      | `sim/ticket-triage/functions/policy.js`: the same email pattern on the model's answer (`sensitive()`): 40,000 characters of `a1` take about 8 s, two million do not finish. A model's token limit bounds a real answer.                                                                                                                                                                                | Reject an answer over a size (rationale 1,000, reply 1,500, facts 20, value/evidence 500) in `schemaProblem` before any regex; anchor the email pattern with a leading `\b` and a bounded local part.     |
| 7   | low      | `sim/lead-triage/functions/policy.js` has no size bound on any answer field, and, unlike the ticket policy, no sensitive-text check: a rationale or fact value may repeat an email, phone number or key that the lead's message held. It is shown to the approver and stored in the approval diff (a purge removes it), never written to HubSpot.                                                      | Port the ticket workflow's `SENSITIVE` check and size bounds to the lead policy as a new check (`no_sensitive_text`); needs a lead version, a re-record and the scorers' list in `evals/scorers/case.ts`. |
| 8   | info     | Recordings are unsigned. Replay catches an edited summary, a changed case, a relabelled version, a foreign model; someone who rewrites cases, summary and run IDs consistently passes it. The defence is review of the diff.                                                                                                                                                                           | Keep `evals/recordings/` under CODEOWNERS review; a signature would need a key the CI doesn't hold.                                                                                                       |
| 9   | info     | No explicit timeout on the Human or Agent block: a proposal waits until a person decides or the run is cancelled. A pending approval older than a day is not marked stale. The console's pending list shows the oldest 25.                                                                                                                                                                             | Phase 11: an expiry that cancels the run and rejects its approval; page the pending list.                                                                                                                 |
| 10  | info     | The console's `approver` is typed by whoever holds the one admin passcode; there is no per-decision token to expire or replay (the passcode is checked in constant time and the route is rate limited).                                                                                                                                                                                                | Already stated in the threat model; a per-approver login is out of scope at $0.                                                                                                                           |

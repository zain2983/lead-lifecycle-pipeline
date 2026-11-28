# 0008. What guards the triage write

- **Status:** accepted
- **Date:** 2026-11-29
- **Evidence:** [`docs/evidence/phase-5/`](../evidence/phase-5/README.md)

## Context

An approved proposal writes to a CRM record that people also edit, possibly hours after the proposal was made (an
approval waits whenever the Mac or the person is away). Sim's Human block pauses the run; it doesn't know whether the
record moved meanwhile. Its notification webhook is best effort: in v0.9.66 a failed notification is logged and the
run pauses anyway. And any `409` on resume can mean "already decided" or "resume in progress".

## Decision

1. **The checks run in the workflow, before the person.** `functions/policy.js` blocks an invalid answer, low
   confidence, a replaced protected value, an opted-out contact, a backward lifecycle move and health words. A blocked
   proposal asks nobody and writes nothing. A record that already has a `triage_disposition` counts as protected, so
   a second proposal for it is always blocked.
2. **The record is read again after the approval.** If any value the person was shown has changed, or the contact has
   opted out, the run ends `held_after_approval` and writes nothing. The person approved a diff, not a blank cheque.
3. **The database decides who decided.** The console writes the `Approval` row only while `decision` is null, so a
   second decision is `409`. Sim's own refusal of a second resume is the second lock.
4. **The worker reads before it resumes.** It resumes only a run Sim reports `paused` at that pause point. After a
   `409` or a lost answer it reads the run again and marks the approval resumed only if the run moved on.
5. **A lost notification is recovered.** The worker reads runs that are still open and builds the missing `Approval`
   from the pause point's Display Data.
6. **One run per event.** The `AgentRun` is written before the execute call, and a retry or replay reuses its run ID
   and version, whatever the configured version has become.

## Consequences

- A proposal blocked by a check reaches no approval queue. The console lists it under recent runs; a person handles
  the record in the CRM.
- A run that fails on Sim (a model error after its retries, say) is recorded `failed` and not restarted: its run ID is
  claimed. Re-triage needs a new event or a new workflow version and event. Phase 11 can add a deliberate re-run.
- The re-read narrows the race to the time between that read and the update. The update isn't conditional, so a
  change made in that gap would be overwritten.
- A fallback approval has no `checks` list (the workflow pauses only when all passed).
- A privacy deletion turns an unresumed approval into a rejection, so the run ends without a write. Sim's own logs and
  paused-run snapshots still hold the text until Sim's retention removes them.

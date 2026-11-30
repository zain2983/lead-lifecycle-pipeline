# Timed drills

Practice for a short skills assessment: find one unknown fault and write it up, **in under 2 hours**.

This folder holds the notes, one per drill. Two are wanted (PLAN Phase 13.7). **None is written yet:** they are
the author's own timed practice.

## Run one

1. Start local Postgres (`pnpm db:up`). Stay on a local database: the tool refuses any other.
2. Pick a seed you haven't used, then:

   ```sh
   pnpm scenario random --seed 7
   ```

   It takes under a minute. It writes `.drill/seed-7/` (ignored by git): the brief, the server log and a copy
   of the mock CRM.
3. Open `brief.md`, **start a 2-hour clock**, and investigate. Don't read `answer.b64`, and don't read
   `apps/worker/src/scenario/drill.ts` just before.
4. Write the note from the template below, as `docs/qa/drills/<date>-seed-<n>.md`.
5. Only then: `pnpm scenario reveal --seed 7`. Add what you missed under "Afterwards", without editing the rest.

The seed fixes which of the seven broken installs is on, and from which day.

## Template

```markdown
# Drill, seed <n>, <date>

Started <time>, finished <time>.

## Verdict

Go or no-go on spend, in one sentence.

## What is wrong

One paragraph a Growth Manager understands. Since when. Which site. How many leads or conversions.

## Findings

| Finding | Confirmed or hypothesis | Evidence | What to do |
| ------- | ----------------------- | -------- | ---------- |

## What I ruled out

## Fix, and how we will know it worked

## Afterwards (added after reveal)
```

## What to expect

- The reconciliation tells you **where** records stop. The cause is usually upstream: compare the server log,
  the visit, the form's fields and the consent record.
- Compare the days before and after the change. Small daily numbers jump around by themselves.
- Seed 101 was used while building the tool. Pick another.

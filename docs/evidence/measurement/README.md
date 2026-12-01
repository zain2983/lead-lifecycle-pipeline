# Measurement check on simulated traffic

- **Date:** 2026-12-01. **Branch:** `feat/measurement-plan`. **Machine:** macOS, Postgres 17 in
  `llp-postgres-1`, database `measure` on `localhost:5433`.
- **No call was made to any ad platform, HubSpot, Gemini or Sim.** Every platform answer behind these counts came
  from an **in-process fake**. Traffic is simulated. Platform documentation pages were read (links in
  [ADR 0021](../../adr/0021-measurement-plan.md)).
- Dates inside the files follow the machine's clock, in UTC. `pnpm lint:fix` padded the tables of `01`.

| File                 | What it shows                                                         | How it was made                                                                                      |
| -------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `01-seeded-month.md` | 30 simulated days, all four destinations configured, with fake faults | `TEST_MEASUREMENT_FILE=<absolute path> pnpm --filter @repo/worker exec vitest run month-measurement` |
| `02-cli.txt`         | The command itself, on a 14-day drill (Google and Meta only)          | `pnpm scenario random --seed 21`, then `pnpm ops measurement --days 30 --drill 21`                   |

## What the seeded month says

- Six primary rows are `too_few_to_optimise`: Google and Microsoft `sql_accepted` and `verified`, Meta and TikTok
  `lead`. Nothing qualifies to bid at this volume except Google's website `lead`, the planned fallback.
- One `late_for_window`: 1 of 2 Meta `closed_won` came more than 7 days after the click.
- No value mismatch and no request for a never-sent action: the pipeline sends what the plan says. The flags for
  those are shown by unit tests on made-up rows (`packages/reconciliation/test/measurement.test.ts`), not here.
- Meta and TikTok requests are `test_event` ones, so their "accepted" counts would train nothing even if real.

In `02-cli.txt`, Microsoft and TikTok show `primary_no_sends` because the drill doesn't configure them.

## Not proven

- Anything a platform does with these conversions, and every account setting in the plan: there is no account.
- The command on real traffic, or its speed on a large ledger.

## Blocked on Zain

Nothing new. Setting the plan in real accounts waits for the accounts (launch readiness, finding 1).

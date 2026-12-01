# Runbook: the sweeper heartbeat

**Untested against Better Stack:** there is no account yet ([launch readiness](launch-readiness.md), finding 5).

## What pings it

`.github/workflows/sweeper.yml` runs every 10 minutes. Its last step, `pnpm ops heartbeat`, pings
`BETTERSTACK_HEARTBEAT_URL` only after every earlier step succeeded (on the daily run that includes the HubSpot
keep-alive). Unset, the step says `off` and passes.

## Set it up

1. Create a heartbeat in Better Stack (free plan).
2. **Period: 10 minutes**, the sweeper's schedule. It was once planned as daily; a daily period would hide a day of
   missed sweeps.
3. Grace period: GitHub can start scheduled runs late. Start with 20 minutes (a guess) and adjust from a normal
   week.
4. Put the heartbeat's URL in the `production` environment secret `BETTERSTACK_HEARTBEAT_URL`. It is a secret:
   anyone with it can fake a heartbeat.

## When it alerts

1. Open the latest `sweeper` runs. No recent run: GitHub is late, or has disabled the schedule (it does after 60
   days without repository activity). Start one by hand.
2. A failed run: read the first failed step. Then `pnpm ops queues` for dead letters and blocked keys.
3. After the fix, run the workflow once and see the heartbeat recover. `pnpm ops replay` returns held jobs.

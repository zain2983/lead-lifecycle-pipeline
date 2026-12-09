# Runbook: the sweeper heartbeat

**Untested against Better Stack:** there is no account yet ([launch readiness](launch-readiness.md), finding 5).

## What pings it

`.github/workflows/sweeper.yml` is started by GitHub's schedule (a median 7 hours apart, up to 21.5) and, once its
token is in place, by a database job every 10 minutes ([ADR 0024](../adr/0024-sweep-dispatch.md)). Its last step, `pnpm ops heartbeat`, pings
`BETTERSTACK_HEARTBEAT_URL` only after every earlier step succeeded (on the daily run that includes the HubSpot
keep-alive). Unset, the step says `off` and passes.

## Set it up

1. Create a heartbeat in Better Stack (free plan).
2. **Period and grace** depend on what starts the sweeper:
   - GitHub's schedule only: period 1 day, grace 1 hour. A shorter period alerts on GitHub's ordinary gaps.
   - With the database job running: period 10 minutes, grace 20 minutes.
3. Both are untested; adjust from a normal week.
4. Put the heartbeat's URL in the `production` environment secret `BETTERSTACK_HEARTBEAT_URL`. It is a secret:
   anyone with it can fake a heartbeat.

## When it alerts

1. Open the latest `sweeper` runs. No recent run: GitHub is late, or has disabled the schedule (it does after 60
   days without repository activity). With the database job on, check its answers too
   ([ADR 0024](../adr/0024-sweep-dispatch.md), step 3; 401 means the token expired). Start one by hand.
2. A failed run: read the first failed step. Then `pnpm ops queues` for dead letters and blocked keys.
3. After the fix, run the workflow once and see the heartbeat recover. `pnpm ops replay` returns held jobs.

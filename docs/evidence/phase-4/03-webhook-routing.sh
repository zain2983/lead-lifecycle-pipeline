#!/bin/zsh
# Run from the repo root with `next start --port 3100` up (a production build), started with the same
# synthetic client secret. Database: the local one in .env.
export HUBSPOT_CLIENT_SECRET=synthetic-offline-secret-phase4
export PUBLIC_WEBHOOK_URL=http://localhost:3100/api/webhooks/hubspot
q() { echo "\$ psql -c \"$1\""; docker exec llp-postgres-1 psql -U app -d phase4 -c "$1"; }
step() { echo; echo "=== $1"; }
run() { echo "\$ $*"; "$@" 2>&1 | grep -v '^\$ \|^> \|^$'; echo "exit $pipestatus[1]"; }

echo "commit $(git rev-parse --short HEAD), $(date -u +%FT%TZ), database phase4 on localhost:5433"
step "1. One contact creation sent 3 times (HubSpot's retries), then a batch with stage changes, twice"
for n in 0 1 2; do run pnpm -s hs:replay packages/crm-hubspot/fixtures/contact-creation.json --attempt $n; done
run pnpm -s hs:replay packages/crm-hubspot/fixtures/batch-mixed.json
run pnpm -s hs:replay packages/crm-hubspot/fixtures/batch-mixed.json --attempt 1
step "2. Jobs on the app's queues: one triage job, keyed to the contact; nothing on conversion-*"
q "select name, state, singleton_key, policy, retry_limit, heartbeat_seconds, expire_seconds from pgboss.job where name !~ '^__' order by name, created_on"

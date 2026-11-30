#!/usr/bin/env bash
# EXPLAIN (ANALYZE) for sql/diagnostics/*.sql on bulk synthetic rows, before and after the new indexes.
# Everything happens in one transaction that is rolled back: the database is left as it was.
# usage: docs/evidence/phase-13/explain.sh <database>   (local Docker Postgres only)
set -euo pipefail
cd "$(dirname "$0")/../../.."
database="$1"
indexes=(
  'lead_submitted_at_idx ON lead (submitted_at)'
  'crm_event_occurred_at_idx ON crm_event (occurred_at)'
  'conversion_event_event_time_idx ON conversion_event (event_time)'
  'delivery_attempt_started_at_idx ON delivery_attempt (started_at)'
  'consent_record_recorded_at_idx ON consent_record (recorded_at)'
)
{
  echo 'BEGIN;'
  for index in "${indexes[@]}"; do echo "DROP INDEX IF EXISTS ${index%% *};"; done
  cat docs/evidence/phase-13/bulk.sql
  for round in before after; do
    if [ "$round" = after ]; then
      for index in "${indexes[@]}"; do echo "CREATE INDEX ${index};"; done
      echo 'ANALYZE;'
    fi
    for file in sql/diagnostics/*.sql; do
      echo "\\echo"
      echo "\\echo === $round: $(basename "$file") ==="
      echo 'EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY ON)'
      cat "$file"
    done
  done
  echo 'ROLLBACK;'
} | docker exec -i llp-postgres-1 psql -U app -d "$database" -v ON_ERROR_STOP=1 -qAt

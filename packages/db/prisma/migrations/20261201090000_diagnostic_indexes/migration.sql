-- Phase 13.5: indexes the diagnostic queries (sql/diagnostics) and the reconciliation's date windows
-- justify. Measured with docs/evidence/phase-13/explain.sh; see sql/diagnostics/README.md.
CREATE INDEX "lead_submitted_at_idx" ON "lead"("submitted_at");
CREATE INDEX "crm_event_occurred_at_idx" ON "crm_event"("occurred_at");
CREATE INDEX "conversion_event_event_time_idx" ON "conversion_event"("event_time");
CREATE INDEX "delivery_attempt_started_at_idx" ON "delivery_attempt"("started_at");

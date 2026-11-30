-- Phase 9: the HubSpot portal a web-form lead is meant for, known at submit, before the contact exists.
-- `hubspot_portal_id` can't hold it: it is set together with the contact ID (lead_hubspot_ids_together).
-- The triage upsert matches a web-form lead by email only inside this portal. Additive; no new table.
ALTER TABLE "lead" ADD COLUMN "hubspot_target_portal_id" BIGINT;

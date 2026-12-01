-- One HubSpot read per stage change: the CRM record's click values as they were read when the conversion was
-- recorded or fanned out, so the sends to each destination don't each read the contact again. Click IDs
-- only, and a privacy deletion removes them like the session's. conversion_event already has RLS.

ALTER TABLE "conversion_event" ADD COLUMN "crm_clicks" JSONB;

CREATE OR REPLACE FUNCTION "purge_lead_identity"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public."identifier" WHERE "lead_id" = NEW."id";
  UPDATE public."attribution_session"
     SET "landing_url" = NULL, "referrer" = NULL, "gclid" = NULL, "gbraid" = NULL, "wbraid" = NULL,
         "fbclid" = NULL, "fbc" = NULL, "fbp" = NULL, "msclkid" = NULL, "ttclid" = NULL, "user_agent" = NULL,
         "pii_purged_at" = NEW."pii_purged_at", "updated_at" = now()
   WHERE "id" = NEW."session_id" AND "pii_purged_at" IS NULL;
  UPDATE public."conversion_event" SET "crm_clicks" = NULL
   WHERE "lead_id" = NEW."id" AND "crm_clicks" IS NOT NULL;
  RETURN NULL;
END $$;

-- A read that finishes after the deletion stores nothing.
CREATE FUNCTION "drop_crm_clicks_of_purged_lead"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE purged TIMESTAMPTZ;
BEGIN
  SELECT "pii_purged_at" INTO purged FROM public."lead" WHERE "id" = NEW."lead_id" FOR SHARE;
  IF purged IS NOT NULL THEN
    NEW."crm_clicks" := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "conversion_event_crm_clicks_not_purged" BEFORE INSERT OR UPDATE OF "crm_clicks" ON "conversion_event"
  FOR EACH ROW WHEN (NEW."crm_clicks" IS NOT NULL)
  EXECUTE FUNCTION "drop_crm_clicks_of_purged_lead"();

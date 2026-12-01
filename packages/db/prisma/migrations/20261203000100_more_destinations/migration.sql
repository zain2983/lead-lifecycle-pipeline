-- ADR 0015: the two new click IDs on a session, covered by privacy deletion like the others, and the two
-- constraints that named the destinations.

ALTER TABLE "attribution_session" ADD COLUMN "msclkid" TEXT, ADD COLUMN "ttclid" TEXT;

ALTER TABLE "attribution_session" DROP CONSTRAINT "attribution_session_pii_purged";
ALTER TABLE "attribution_session" ADD CONSTRAINT "attribution_session_pii_purged"
  CHECK ("pii_purged_at" IS NULL OR ("landing_url" IS NULL AND "referrer" IS NULL AND "gclid" IS NULL
    AND "gbraid" IS NULL AND "wbraid" IS NULL AND "fbclid" IS NULL AND "fbc" IS NULL AND "fbp" IS NULL
    AND "msclkid" IS NULL AND "ttclid" IS NULL AND "user_agent" IS NULL));

CREATE OR REPLACE FUNCTION "purge_lead_identity"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public."identifier" WHERE "lead_id" = NEW."id";
  UPDATE public."attribution_session"
     SET "landing_url" = NULL, "referrer" = NULL, "gclid" = NULL, "gbraid" = NULL, "wbraid" = NULL,
         "fbclid" = NULL, "fbc" = NULL, "fbp" = NULL, "msclkid" = NULL, "ttclid" = NULL, "user_agent" = NULL,
         "pii_purged_at" = NEW."pii_purged_at", "updated_at" = now()
   WHERE "id" = NEW."session_id" AND "pii_purged_at" IS NULL;
  RETURN NULL;
END $$;

-- Microsoft adjusts through its API and can do nothing else; Meta and TikTok can't correct an event; Data
-- Manager and the upload file are Google's.
ALTER TABLE "correction_batch" DROP CONSTRAINT "correction_batch_path_for_destination";
ALTER TABLE "correction_batch" ADD CONSTRAINT "correction_batch_path_for_destination"
  CHECK (("destination" = 'google' AND "path" <> 'microsoft_api')
    OR ("destination" = 'microsoft' AND "path" IN ('microsoft_api', 'not_correctable'))
    OR "path" = 'not_correctable');

ALTER TABLE "reconciliation_row" DROP CONSTRAINT "reconciliation_row_destination_known";
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_destination_known"
  CHECK ("destination" IN ('all', 'google', 'meta', 'microsoft', 'tiktok'));

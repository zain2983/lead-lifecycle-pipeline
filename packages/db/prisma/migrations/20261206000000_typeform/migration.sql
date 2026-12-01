-- ADR 0020: Typeform as a lead source. One row per response that became a lead: the response token is what
-- makes a redelivery a no-op, and `payload` is the response as received. Its leads are `web_form` leads, so
-- `lead` and its enum don't change.

CREATE TABLE "typeform_response" (
    "id" BIGSERIAL NOT NULL,
    "form_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "delivery_event_id" TEXT NOT NULL,
    "lead_id" UUID NOT NULL,
    "payload" JSONB,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "typeform_response_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "typeform_response_form_id_token_key" ON "typeform_response"("form_id", "token");
CREATE INDEX "typeform_response_lead_id_idx" ON "typeform_response"("lead_id");

ALTER TABLE "typeform_response" ADD CONSTRAINT "typeform_response_lead_id_fkey"
  FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- As every table in public (migration 20261128161500_enable_rls_public).
ALTER TABLE "typeform_response" ENABLE ROW LEVEL SECURITY;

-- A privacy purge of the lead takes the stored response with it. The row stays, so a redelivery after the
-- purge is still recognised and refills nothing.
CREATE OR REPLACE FUNCTION "purge_lead_identity"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public."identifier" WHERE "lead_id" = NEW."id";
  UPDATE public."typeform_response" SET "payload" = NULL WHERE "lead_id" = NEW."id";
  UPDATE public."attribution_session"
     SET "landing_url" = NULL, "referrer" = NULL, "gclid" = NULL, "gbraid" = NULL, "wbraid" = NULL,
         "fbclid" = NULL, "fbc" = NULL, "fbp" = NULL, "msclkid" = NULL, "ttclid" = NULL, "user_agent" = NULL,
         "pii_purged_at" = NEW."pii_purged_at", "updated_at" = now()
   WHERE "id" = NEW."session_id" AND "pii_purged_at" IS NULL;
  UPDATE public."conversion_event" SET "crm_clicks" = NULL
   WHERE "lead_id" = NEW."id" AND "crm_clicks" IS NOT NULL;
  RETURN NULL;
END $$;

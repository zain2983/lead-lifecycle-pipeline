-- CreateEnum
CREATE TYPE "ad_destination" AS ENUM ('google', 'meta');

-- CreateEnum
CREATE TYPE "consent_state" AS ENUM ('granted', 'denied', 'unspecified');

-- CreateEnum
CREATE TYPE "identifier_type" AS ENUM ('email', 'phone');

-- CreateEnum
CREATE TYPE "conversion_action" AS ENUM ('lead', 'call', 'mql', 'qualified_call', 'sql_accepted', 'verified', 'showed', 'closed_won', 'admit');

-- CreateEnum
CREATE TYPE "conversion_tier" AS ENUM ('primary', 'secondary');

-- CreateEnum
CREATE TYPE "conversion_recorder" AS ENUM ('website', 'call_tracking', 'agent_approved', 'person', 'simulated_sales');

-- CreateEnum
CREATE TYPE "delivery_state" AS ENUM ('accepted', 'partial', 'rejected', 'not_sent_policy', 'duplicate', 'pending', 'unknown');

-- CreateEnum
CREATE TYPE "delivery_mode" AS ENUM ('validate_only', 'test_event', 'ingest');

-- CreateEnum
CREATE TYPE "correction_path" AS ENUM ('data_manager', 'ui_file', 'not_correctable');

-- CreateEnum
CREATE TYPE "correction_kind" AS ENUM ('retract', 'restate');

-- CreateEnum
CREATE TYPE "reconciliation_bucket" AS ENUM ('passed', 'excluded_by_policy', 'lost_or_pending');

-- DropIndex
DROP INDEX "lead_synthetic_key_key";

-- CreateTable
CREATE TABLE "attribution_session" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "site_id" UUID NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "landing_url" TEXT,
    "referrer" TEXT,
    "gclid" TEXT,
    "gbraid" TEXT,
    "wbraid" TEXT,
    "fbclid" TEXT,
    "fbc" TEXT,
    "fbp" TEXT,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_term" TEXT,
    "utm_content" TEXT,
    "user_agent" TEXT,
    "pii_purged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attribution_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_record" (
    "id" BIGSERIAL NOT NULL,
    "session_id" UUID,
    "lead_id" UUID,
    "ad_storage" "consent_state" NOT NULL,
    "analytics_storage" "consent_state" NOT NULL,
    "ad_user_data" "consent_state" NOT NULL,
    "ad_personalization" "consent_state" NOT NULL,
    "gpc" BOOLEAN NOT NULL,
    "banner_version" TEXT,
    "region_rule" TEXT,
    "source" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identifier" (
    "id" BIGSERIAL NOT NULL,
    "lead_id" UUID NOT NULL,
    "type" "identifier_type" NOT NULL,
    "normalized_for" "ad_destination" NOT NULL,
    "sha256" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identifier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversion_event" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "lead_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "action" "conversion_action" NOT NULL,
    "occurrence_key" TEXT NOT NULL DEFAULT '',
    "tier" "conversion_tier" NOT NULL,
    "recorded_by" "conversion_recorder" NOT NULL,
    "crm_event_id" BIGINT,
    "event_time" TIMESTAMPTZ(3) NOT NULL,
    "click_at" TIMESTAMPTZ(3),
    "value" DECIMAL(12,2),
    "currency" TEXT,
    "routing_decision" JSONB NOT NULL,
    "rule_version" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversion_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_attempt" (
    "id" BIGSERIAL NOT NULL,
    "conversion_event_id" UUID NOT NULL,
    "destination" "ad_destination" NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "mode" "delivery_mode" NOT NULL,
    "request_redacted" JSONB NOT NULL,
    "response" JSONB,
    "http_status" INTEGER,
    "status" "delivery_state" NOT NULL,
    "error_class" TEXT,
    "platform_request_id" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_status" (
    "conversion_event_id" UUID NOT NULL,
    "destination" "ad_destination" NOT NULL,
    "state" "delivery_state" NOT NULL,
    "reason" TEXT,
    "rule_version" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_status_pkey" PRIMARY KEY ("conversion_event_id","destination")
);

-- CreateTable
CREATE TABLE "correction_batch" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "destination" "ad_destination" NOT NULL,
    "path" "correction_path" NOT NULL,
    "rule_version" TEXT NOT NULL,
    "decision" "approval_decision",
    "approver" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "file_path" TEXT,
    "submitted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "correction_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "correction_item" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "batch_id" UUID NOT NULL,
    "conversion_event_id" UUID NOT NULL,
    "kind" "correction_kind" NOT NULL,
    "reason" TEXT NOT NULL,
    "restated_value" DECIMAL(12,2),
    "currency" TEXT,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "result" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "correction_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_run" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "click_date_from" DATE NOT NULL,
    "click_date_to" DATE NOT NULL,
    "time_zone" TEXT NOT NULL,
    "rule_version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "unexplained_gap" INTEGER,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "reconciliation_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_row" (
    "id" BIGSERIAL NOT NULL,
    "run_id" UUID NOT NULL,
    "click_date" DATE NOT NULL,
    "action" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "hop" TEXT NOT NULL,
    "bucket" "reconciliation_bucket" NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "rule_version" TEXT,
    "count" INTEGER NOT NULL,
    "immature" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "reconciliation_row_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attribution_session_site_id_first_seen_at_idx" ON "attribution_session"("site_id", "first_seen_at");

-- CreateIndex
CREATE INDEX "consent_record_lead_id_recorded_at_idx" ON "consent_record"("lead_id", "recorded_at");

-- CreateIndex
CREATE INDEX "consent_record_session_id_recorded_at_idx" ON "consent_record"("session_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "identifier_lead_id_type_normalized_for_sha256_key" ON "identifier"("lead_id", "type", "normalized_for", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "conversion_event_event_id_key" ON "conversion_event"("event_id");

-- CreateIndex
CREATE INDEX "conversion_event_crm_event_id_idx" ON "conversion_event"("crm_event_id");

-- CreateIndex
CREATE INDEX "conversion_event_click_at_action_idx" ON "conversion_event"("click_at", "action");

-- CreateIndex
CREATE UNIQUE INDEX "conversion_event_lead_id_action_occurrence_key_key" ON "conversion_event"("lead_id", "action", "occurrence_key");

-- CreateIndex
CREATE INDEX "delivery_attempt_platform_request_id_idx" ON "delivery_attempt"("platform_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_attempt_conversion_event_id_destination_attempt_nu_key" ON "delivery_attempt"("conversion_event_id", "destination", "attempt_number");

-- CreateIndex
CREATE INDEX "delivery_status_state_destination_idx" ON "delivery_status"("state", "destination");

-- CreateIndex
CREATE INDEX "correction_item_conversion_event_id_idx" ON "correction_item"("conversion_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "correction_item_batch_id_conversion_event_id_key" ON "correction_item"("batch_id", "conversion_event_id");

-- CreateIndex
CREATE INDEX "reconciliation_run_click_date_from_click_date_to_idx" ON "reconciliation_run"("click_date_from", "click_date_to");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_row_run_id_click_date_action_destination_hop_key" ON "reconciliation_row"("run_id", "click_date", "action", "destination", "hop", "bucket", "reason");

-- CreateIndex
CREATE INDEX "lead_session_id_idx" ON "lead"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_hubspot_portal_id_synthetic_key_key" ON "lead"("hubspot_portal_id", "synthetic_key");

-- AddForeignKey
ALTER TABLE "attribution_session" ADD CONSTRAINT "attribution_session_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identifier" ADD CONSTRAINT "identifier_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_crm_event_id_fkey" FOREIGN KEY ("crm_event_id") REFERENCES "crm_event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_status" ADD CONSTRAINT "delivery_status_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "correction_item" ADD CONSTRAINT "correction_item_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "correction_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "correction_item" ADD CONSTRAINT "correction_item_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "reconciliation_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Everything below is hand-written; never regenerate this migration. Prisma can't declare CHECK
-- constraints, row-level security or triggers, and `migrate dev` doesn't drop what it doesn't model.

-- Row-level security on every new table, with no policy (see 20261128161500_enable_rls_public).
ALTER TABLE "attribution_session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_record" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "identifier" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversion_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_attempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_status" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "correction_batch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "correction_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reconciliation_run" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reconciliation_row" ENABLE ROW LEVEL SECURITY;

-- Attribution, consent and identity -------------------------------------------------------------------

ALTER TABLE "attribution_session" ADD CONSTRAINT "attribution_session_seen_order"
  CHECK ("last_seen_at" >= "first_seen_at");
ALTER TABLE "attribution_session" ADD CONSTRAINT "attribution_session_pii_purged"
  CHECK ("pii_purged_at" IS NULL OR ("landing_url" IS NULL AND "referrer" IS NULL AND "gclid" IS NULL
    AND "gbraid" IS NULL AND "wbraid" IS NULL AND "fbclid" IS NULL AND "fbc" IS NULL AND "fbp" IS NULL
    AND "user_agent" IS NULL));

ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_has_subject"
  CHECK ("session_id" IS NOT NULL OR "lead_id" IS NOT NULL);
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_source_known"
  CHECK ("source" IN ('banner', 'form', 'server_gpc', 'synthetic_seed'));

ALTER TABLE "identifier" ADD CONSTRAINT "identifier_sha256_format"
  CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- Conversions and delivery ----------------------------------------------------------------------------

-- sha256 hex, or the browser's UUID, which only the website `lead` uses.
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_event_id_format"
  CHECK ("event_id" ~ '^[0-9a-f]{64}$'
    OR ("action" = 'lead' AND "recorded_by" = 'website'
      AND "event_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));
-- Same split as `CONVERSION_ACTIONS` in @repo/core (a test compares them).
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_occurrence_key"
  CHECK (("action" IN ('call', 'showed', 'closed_won', 'admit')) = ("occurrence_key" <> ''));
-- The agent never sets a primary action; a primary one is a sales outcome a person recorded.
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_agent_never_primary"
  CHECK ("recorded_by" <> 'agent_approved' OR "tier" = 'secondary');
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_primary_is_a_sales_outcome"
  CHECK ("tier" <> 'primary' OR ("recorded_by" IN ('person', 'simulated_sales')
    AND "action" IN ('sql_accepted', 'verified', 'showed', 'closed_won', 'admit')));
ALTER TABLE "conversion_event" ADD CONSTRAINT "conversion_event_value_with_currency"
  CHECK (("value" IS NULL) = ("currency" IS NULL) AND ("value" IS NULL OR "value" >= 0)
    AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'));

ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_number_positive"
  CHECK ("attempt_number" >= 1);
ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_time_order"
  CHECK ("finished_at" >= "started_at");
ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_error_class_known"
  CHECK ("error_class" IN ('bad_data', 'config', 'auth', 'rate_limited', 'transient', 'retry_later',
    'duplicate', 'unclassified'));
-- Something withheld by policy was never sent, and `accepted` needs a 2xx answer: a timeout can't be one.
ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_was_sent"
  CHECK ("status" <> 'not_sent_policy');
ALTER TABLE "delivery_attempt" ADD CONSTRAINT "delivery_attempt_accepted_was_answered"
  CHECK ("status" <> 'accepted' OR ("http_status" IS NOT NULL AND "http_status" BETWEEN 200 AND 299));

ALTER TABLE "delivery_status" ADD CONSTRAINT "delivery_status_reason_required"
  CHECK ("state" IN ('accepted', 'pending') OR "reason" IS NOT NULL);
ALTER TABLE "delivery_status" ADD CONSTRAINT "delivery_status_policy_has_rule"
  CHECK ("state" <> 'not_sent_policy' OR "rule_version" IS NOT NULL);

-- Corrections -----------------------------------------------------------------------------------------

ALTER TABLE "correction_batch" ADD CONSTRAINT "correction_batch_decided_together"
  CHECK (("decision" IS NULL AND "approver" IS NULL AND "decided_at" IS NULL)
    OR ("decision" IS NOT NULL AND "approver" IS NOT NULL AND "decided_at" IS NOT NULL));
ALTER TABLE "correction_batch" ADD CONSTRAINT "correction_batch_submitted_after_approval"
  CHECK ("submitted_at" IS NULL
    OR ("decision" IS NOT NULL AND "decision" = 'approved' AND "path" <> 'not_correctable'));
-- Meta has no way to correct an event; Data Manager and the upload file are Google's.
ALTER TABLE "correction_batch" ADD CONSTRAINT "correction_batch_path_for_destination"
  CHECK ("destination" = 'google' OR "path" = 'not_correctable');

ALTER TABLE "correction_item" ADD CONSTRAINT "correction_item_reason_known"
  CHECK ("reason" IN ('spam', 'test', 'duplicate', 'refund'));
ALTER TABLE "correction_item" ADD CONSTRAINT "correction_item_status_known"
  CHECK ("status" IN ('prepared', 'submitted', 'applied', 'rejected', 'unknown', 'not_correctable',
    'cannot_adjust_original_not_recorded', 'quarantined_outside_window'));
ALTER TABLE "correction_item" ADD CONSTRAINT "correction_item_restated_total"
  CHECK (("kind" = 'restate') = ("restated_value" IS NOT NULL)
    AND ("restated_value" IS NULL) = ("currency" IS NULL)
    AND ("restated_value" IS NULL OR "restated_value" >= 0)
    AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'));

-- Reconciliation --------------------------------------------------------------------------------------

ALTER TABLE "reconciliation_run" ADD CONSTRAINT "reconciliation_run_status_known"
  CHECK ("status" IN ('running', 'completed', 'failed'));
ALTER TABLE "reconciliation_run" ADD CONSTRAINT "reconciliation_run_date_order"
  CHECK ("click_date_to" >= "click_date_from");
ALTER TABLE "reconciliation_run" ADD CONSTRAINT "reconciliation_run_completed_has_gap"
  CHECK ("status" <> 'completed' OR ("completed_at" IS NOT NULL AND "unexplained_gap" IS NOT NULL));

ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_action_known"
  CHECK ("action" IN ('all', 'lead', 'call', 'mql', 'qualified_call', 'sql_accepted', 'verified', 'showed',
    'closed_won', 'admit'));
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_destination_known"
  CHECK ("destination" IN ('all', 'google', 'meta'));
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_hop_known"
  CHECK ("hop" IN ('sessions', 'leads', 'hubspot_contacts', 'stage_events', 'conversion_events', 'sent',
    'platform_status'));
-- Every gap has a reason, and a policy exclusion names the rule behind it.
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_gap_has_reason"
  CHECK (("bucket" = 'passed') = ("reason" = ''));
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_policy_has_rule"
  CHECK ("bucket" <> 'excluded_by_policy' OR "rule_version" IS NOT NULL);
ALTER TABLE "reconciliation_row" ADD CONSTRAINT "reconciliation_row_count_nonnegative"
  CHECK ("count" >= 0);

-- Append-only ledgers ---------------------------------------------------------------------------------

CREATE FUNCTION "refuse_change_to_append_only"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is refused', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END $$;

CREATE TRIGGER "consent_record_append_only" BEFORE UPDATE OR DELETE ON "consent_record"
  FOR EACH ROW EXECUTE FUNCTION "refuse_change_to_append_only"();
CREATE TRIGGER "consent_record_no_truncate" BEFORE TRUNCATE ON "consent_record"
  FOR EACH STATEMENT EXECUTE FUNCTION "refuse_change_to_append_only"();
CREATE TRIGGER "delivery_attempt_append_only" BEFORE UPDATE OR DELETE ON "delivery_attempt"
  FOR EACH ROW EXECUTE FUNCTION "refuse_change_to_append_only"();
CREATE TRIGGER "delivery_attempt_no_truncate" BEFORE TRUNCATE ON "delivery_attempt"
  FOR EACH STATEMENT EXECUTE FUNCTION "refuse_change_to_append_only"();

-- Privacy deletion ------------------------------------------------------------------------------------

-- A hash is still personal data. Done in the database so that whatever purges a lead covers these too.
CREATE FUNCTION "purge_lead_identity"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM public."identifier" WHERE "lead_id" = NEW."id";
  UPDATE public."attribution_session"
     SET "landing_url" = NULL, "referrer" = NULL, "gclid" = NULL, "gbraid" = NULL, "wbraid" = NULL,
         "fbclid" = NULL, "fbc" = NULL, "fbp" = NULL, "user_agent" = NULL,
         "pii_purged_at" = NEW."pii_purged_at", "updated_at" = now()
   WHERE "id" = NEW."session_id" AND "pii_purged_at" IS NULL;
  RETURN NULL;
END $$;

CREATE TRIGGER "lead_purge_identity" AFTER UPDATE OF "pii_purged_at" ON "lead"
  FOR EACH ROW WHEN (OLD."pii_purged_at" IS NULL AND NEW."pii_purged_at" IS NOT NULL)
  EXECUTE FUNCTION "purge_lead_identity"();

-- FOR SHARE waits for a purge in progress, so an identifier can't slip in behind it.
CREATE FUNCTION "refuse_identifier_for_purged_lead"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  purged timestamptz;
BEGIN
  SELECT "pii_purged_at" INTO purged FROM public."lead" WHERE "id" = NEW."lead_id" FOR SHARE;
  IF purged IS NOT NULL THEN
    RAISE EXCEPTION 'the lead''s personal data was deleted: no identifier may be stored for it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'identifier_lead_not_purged';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "identifier_lead_not_purged" BEFORE INSERT OR UPDATE ON "identifier"
  FOR EACH ROW EXECUTE FUNCTION "refuse_identifier_for_purged_lead"();

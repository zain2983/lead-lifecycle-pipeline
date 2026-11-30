-- Phase 16: Salesforce Change Data Capture (docs/adr/0013-salesforce-cdc.md). Additive.
-- CreateTable
CREATE TABLE "salesforce_change_event" (
    "id" BIGSERIAL NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "entity_name" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "change_type" TEXT NOT NULL,
    "change_origin" TEXT,
    "transaction_key" TEXT NOT NULL,
    "sequence_number" INTEGER NOT NULL,
    "commit_timestamp" TIMESTAMPTZ(3) NOT NULL,
    "commit_number" BIGINT,
    "commit_user" TEXT,
    "changed_fields" TEXT[],
    "nulled_fields" TEXT[],
    "fields" JSONB NOT NULL,
    "replay_id" BYTEA NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lead_id" UUID,
    "outcome" TEXT,
    "mapping_version" TEXT,
    "processed_at" TIMESTAMPTZ(3),
    "conversion_event_id" UUID,
    "reread_status" TEXT,
    "reread_at" TIMESTAMPTZ(3),
    "reread_result" JSONB,

    CONSTRAINT "salesforce_change_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salesforce_record_link" (
    "org_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "entity_name" TEXT NOT NULL,
    "lead_id" UUID NOT NULL,
    "matched_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salesforce_record_link_pkey" PRIMARY KEY ("org_id","record_id")
);

-- CreateTable
CREATE TABLE "salesforce_replay_cursor" (
    "org_id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "replay_id" BYTEA,
    "replay_refused_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salesforce_replay_cursor_pkey" PRIMARY KEY ("org_id","topic")
);

-- CreateIndex
CREATE UNIQUE INDEX "salesforce_change_event_dedupe_key_key" ON "salesforce_change_event"("dedupe_key");

-- CreateIndex
CREATE INDEX "salesforce_change_event_org_id_record_id_commit_timestamp_idx" ON "salesforce_change_event"("org_id", "record_id", "commit_timestamp");

-- CreateIndex
CREATE INDEX "salesforce_change_event_lead_id_idx" ON "salesforce_change_event"("lead_id");

-- CreateIndex
CREATE INDEX "salesforce_change_event_conversion_event_id_idx" ON "salesforce_change_event"("conversion_event_id");

-- CreateIndex
CREATE INDEX "salesforce_change_event_reread_status_idx" ON "salesforce_change_event"("reread_status");

-- CreateIndex
CREATE INDEX "salesforce_record_link_lead_id_idx" ON "salesforce_record_link"("lead_id");

-- AddForeignKey
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salesforce_record_link" ADD CONSTRAINT "salesforce_record_link_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: every table in public has row-level security (20261128161500_enable_rls_public).
ALTER TABLE "salesforce_change_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "salesforce_record_link" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "salesforce_replay_cursor" ENABLE ROW LEVEL SECURITY;

-- Hand-written CHECKs (Prisma can't declare them).
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_dedupe_key_format"
  CHECK ("dedupe_key" ~ '^sf1:[0-9a-f]{64}$');
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_entity_known"
  CHECK ("entity_name" IN ('Lead', 'Opportunity'));
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_change_type_known"
  CHECK ("change_type" IN ('CREATE', 'UPDATE', 'DELETE', 'UNDELETE', 'SNAPSHOT', 'GAP_CREATE', 'GAP_UPDATE',
    'GAP_DELETE', 'GAP_UNDELETE', 'GAP_OVERFLOW'));
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_sequence_positive"
  CHECK ("sequence_number" >= 1);
-- Data minimisation: nothing outside the allow-list can be stored, whatever writes the row.
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_fields_allow_list"
  CHECK ("fields" - ARRAY['Status', 'IsConverted', 'ConvertedContactId', 'ConvertedOpportunityId', 'StageName',
    'Amount'] = '{}'::jsonb
    AND ("reread_result" IS NULL OR "reread_result" - ARRAY['Status', 'IsConverted', 'ConvertedContactId',
      'ConvertedOpportunityId', 'StageName', 'Amount'] = '{}'::jsonb));
-- A row that says only that something changed (a gap, an overflow, a wildcard ID) is exactly a row with a
-- re-read status, and never has a conversion event.
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_reread_iff_gap"
  CHECK ((left("change_type", 4) = 'GAP_' OR right("record_id", 1) = '*') = ("reread_status" IS NOT NULL));
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_reread_status_known"
  CHECK ("reread_status" IN ('pending', 'done', 'not_found', 'resync_needed'));
ALTER TABLE "salesforce_change_event" ADD CONSTRAINT "salesforce_change_event_gap_never_converts"
  CHECK ("conversion_event_id" IS NULL OR "reread_status" IS NULL);
ALTER TABLE "salesforce_record_link" ADD CONSTRAINT "salesforce_record_link_entity_known"
  CHECK ("entity_name" IN ('Lead', 'Contact', 'Opportunity'));
ALTER TABLE "salesforce_record_link" ADD CONSTRAINT "salesforce_record_link_matched_by_known"
  CHECK ("matched_by" IN ('email', 'converted_lead', 'manual'));

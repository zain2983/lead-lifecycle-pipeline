-- GoHighLevel as a third CRM source (docs/adr/0018-gohighlevel.md). Additive.
-- CreateTable
CREATE TABLE "gohighlevel_event" (
    "id" BIGSERIAL NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "webhook_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "object_id" TEXT NOT NULL,
    "contact_id" TEXT,
    "pipeline_id" TEXT,
    "pipeline_stage_id" TEXT,
    "status" TEXT,
    "monetary_value" DOUBLE PRECISION,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lead_id" UUID,
    "outcome" TEXT,
    "mapping_version" TEXT,
    "processed_at" TIMESTAMPTZ(3),
    "conversion_event_id" UUID,

    CONSTRAINT "gohighlevel_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gohighlevel_contact_link" (
    "location_id" TEXT NOT NULL,
    "contact_id" TEXT NOT NULL,
    "lead_id" UUID NOT NULL,
    "matched_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gohighlevel_contact_link_pkey" PRIMARY KEY ("location_id","contact_id")
);

-- CreateTable
CREATE TABLE "gohighlevel_own_write" (
    "id" BIGSERIAL NOT NULL,
    "location_id" TEXT NOT NULL,
    "opportunity_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "written_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gohighlevel_own_write_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gohighlevel_oauth_token" (
    "location_id" TEXT NOT NULL,
    "company_id" TEXT,
    "refresh_token_ciphertext" BYTEA NOT NULL,
    "refresh_token_iv" BYTEA NOT NULL,
    "refresh_token_auth_tag" BYTEA NOT NULL,
    "scopes" TEXT[],
    "access_token_expires_at" TIMESTAMPTZ(3),
    "last_refreshed_at" TIMESTAMPTZ(3),
    "last_refresh_error" JSONB,
    "last_refresh_error_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gohighlevel_oauth_token_pkey" PRIMARY KEY ("location_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gohighlevel_event_dedupe_key_key" ON "gohighlevel_event"("dedupe_key");

-- CreateIndex
CREATE INDEX "gohighlevel_event_location_id_contact_id_idx" ON "gohighlevel_event"("location_id", "contact_id");

-- CreateIndex
CREATE INDEX "gohighlevel_event_occurred_at_idx" ON "gohighlevel_event"("occurred_at");

-- CreateIndex
CREATE INDEX "gohighlevel_event_lead_id_idx" ON "gohighlevel_event"("lead_id");

-- CreateIndex
CREATE INDEX "gohighlevel_event_conversion_event_id_idx" ON "gohighlevel_event"("conversion_event_id");

-- CreateIndex
CREATE INDEX "gohighlevel_contact_link_lead_id_idx" ON "gohighlevel_contact_link"("lead_id");

-- CreateIndex
CREATE INDEX "gohighlevel_own_write_location_id_opportunity_id_written_at_idx" ON "gohighlevel_own_write"("location_id", "opportunity_id", "written_at");

-- AddForeignKey
ALTER TABLE "gohighlevel_event" ADD CONSTRAINT "gohighlevel_event_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gohighlevel_event" ADD CONSTRAINT "gohighlevel_event_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gohighlevel_contact_link" ADD CONSTRAINT "gohighlevel_contact_link_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written: every table in public has row-level security (20261128161500_enable_rls_public).
ALTER TABLE "gohighlevel_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gohighlevel_contact_link" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gohighlevel_own_write" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gohighlevel_oauth_token" ENABLE ROW LEVEL SECURITY;

-- Hand-written CHECKs (Prisma can't declare them).
ALTER TABLE "gohighlevel_event" ADD CONSTRAINT "gohighlevel_event_dedupe_key_format"
  CHECK ("dedupe_key" ~ '^ghl1:[0-9a-f]{64}$');
ALTER TABLE "gohighlevel_event" ADD CONSTRAINT "gohighlevel_event_type_known"
  CHECK ("event_type" IN ('ContactCreate', 'ContactUpdate', 'OpportunityCreate', 'OpportunityStageUpdate',
    'OpportunityStatusUpdate'));
-- Only an opportunity event can have a conversion.
ALTER TABLE "gohighlevel_event" ADD CONSTRAINT "gohighlevel_event_contact_never_converts"
  CHECK ("conversion_event_id" IS NULL OR left("event_type", 11) = 'Opportunity');
ALTER TABLE "gohighlevel_contact_link" ADD CONSTRAINT "gohighlevel_contact_link_matched_by_known"
  CHECK ("matched_by" IN ('email', 'contact_read', 'manual'));
ALTER TABLE "gohighlevel_own_write" ADD CONSTRAINT "gohighlevel_own_write_field_known"
  CHECK ("field" IN ('stage', 'status'));

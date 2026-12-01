-- AlterEnum
ALTER TYPE "conversion_recorder" ADD VALUE 'simulated_triage';

-- CreateTable
CREATE TABLE "delivery_check" (
    "id" BIGSERIAL NOT NULL,
    "conversion_event_id" UUID NOT NULL,
    "destination" "ad_destination" NOT NULL,
    "platform_request_id" TEXT NOT NULL,
    "check_number" INTEGER NOT NULL,
    "http_status" INTEGER,
    "request_status" TEXT,
    "state" "delivery_state" NOT NULL,
    "response" JSONB,
    "checked_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_check_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_check_conversion_event_id_destination_checked_at_idx" ON "delivery_check"("conversion_event_id", "destination", "checked_at");

-- CreateIndex
CREATE INDEX "delivery_check_platform_request_id_idx" ON "delivery_check"("platform_request_id");

-- AddForeignKey
ALTER TABLE "delivery_check" ADD CONSTRAINT "delivery_check_conversion_event_id_fkey" FOREIGN KEY ("conversion_event_id") REFERENCES "conversion_event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Everything below is hand-written; never regenerate this migration (see 20261128204000_data_model).

ALTER TABLE "delivery_check" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "delivery_check" ADD CONSTRAINT "delivery_check_number_positive"
  CHECK ("check_number" >= 1);
-- A status answer can't say something was withheld by our policy.
ALTER TABLE "delivery_check" ADD CONSTRAINT "delivery_check_was_sent"
  CHECK ("state" <> 'not_sent_policy');

CREATE TRIGGER "delivery_check_append_only" BEFORE UPDATE OR DELETE ON "delivery_check"
  FOR EACH ROW EXECUTE FUNCTION "refuse_change_to_append_only"();
CREATE TRIGGER "delivery_check_no_truncate" BEFORE TRUNCATE ON "delivery_check"
  FOR EACH STATEMENT EXECUTE FUNCTION "refuse_change_to_append_only"();

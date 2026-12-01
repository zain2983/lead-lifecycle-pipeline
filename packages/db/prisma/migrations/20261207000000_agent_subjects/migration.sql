-- ADR 0019, amendment: an agent run, and so its approval, belongs to a subject: a lead or a helpdesk ticket.
-- Additive: existing rows become `lead` runs and keep their lead link. A third subject adds an enum value, a
-- nullable column and a branch of the CHECK.

CREATE TYPE "agent_subject" AS ENUM ('lead', 'ticket');

-- The anchor of a ticket's runs: IDs and dates only. The ticket's text stays in the helpdesk; what quotes it
-- (`agent_run.output`, `approval.diff`) is removed by a purge, which stamps `pii_purged_at` here.
CREATE TABLE "ticket_subject" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "external_id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pii_purged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_subject_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ticket_subject_external_id_key" ON "ticket_subject"("external_id");
CREATE UNIQUE INDEX "ticket_subject_ref_key" ON "ticket_subject"("ref");
CREATE INDEX "ticket_subject_received_at_idx" ON "ticket_subject"("received_at");

-- As every table in public (migration 20261128161500_enable_rls_public).
ALTER TABLE "ticket_subject" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "agent_run" ADD COLUMN "subject_type" "agent_subject" NOT NULL DEFAULT 'lead';
ALTER TABLE "agent_run" ADD COLUMN "ticket_id" UUID;
ALTER TABLE "agent_run" ALTER COLUMN "lead_id" DROP NOT NULL;

CREATE INDEX "agent_run_ticket_id_created_at_idx" ON "agent_run"("ticket_id", "created_at");

ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_ticket_id_fkey"
  FOREIGN KEY ("ticket_id") REFERENCES "ticket_subject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly the link its type names. A ticket has no CRM event and no lead disposition.
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_one_subject"
  CHECK (("subject_type" = 'lead' AND "lead_id" IS NOT NULL AND "ticket_id" IS NULL)
    OR ("subject_type" = 'ticket' AND "ticket_id" IS NOT NULL AND "lead_id" IS NULL
      AND "crm_event_id" IS NULL AND "proposed_disposition" IS NULL));

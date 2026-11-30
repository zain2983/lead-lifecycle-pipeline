-- Phase 14: fixed-window rate limits for the public routes (docs/adr/0012-rate-limits.md). Additive.
CREATE TABLE "rate_limit_window" (
    "route" TEXT NOT NULL,
    "client_hash" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "rate_limit_window_pkey" PRIMARY KEY ("route","client_hash","window_start")
);

CREATE INDEX "rate_limit_window_window_start_idx" ON "rate_limit_window"("window_start");

-- Hand-written: every table in public has row-level security (20261128161500_enable_rls_public).
ALTER TABLE "rate_limit_window" ENABLE ROW LEVEL SECURITY;

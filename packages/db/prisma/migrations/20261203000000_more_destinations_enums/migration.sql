-- Microsoft Advertising and TikTok as destinations (ADR 0015). Alone in this migration: a new enum value
-- can't be used in the transaction that adds it.
ALTER TYPE "ad_destination" ADD VALUE 'microsoft';
ALTER TYPE "ad_destination" ADD VALUE 'tiktok';
ALTER TYPE "correction_path" ADD VALUE 'microsoft_api';

-- ADR 0005 R6 (routing-2): a sensitive site sends Google nothing unless routing_config switches it on. The
-- synthetic rehab site keeps sending click-ID-only imports; a row made before the switch existed gets it here.
UPDATE "site"
SET "routing_config" = "routing_config" || '{"sensitiveGoogleOffline":"click_id_only"}'::jsonb,
    "updated_at" = now()
WHERE "key" = 'rehab' AND "sensitive" AND NOT ("routing_config" ? 'sensitiveGoogleOffline');

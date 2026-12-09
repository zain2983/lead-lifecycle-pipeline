-- Hand-written; never regenerate. Supabase's scheduler starts sweeper.yml every 10 minutes
-- (docs/adr/0024-sweep-dispatch.md). Nothing here is in Prisma's schema.
--
-- Runs only where pg_cron and pg_net are available: local and CI Postgres have neither, so there this
-- migration does nothing. Until the Vault secret `github_sweep_dispatch_token` exists, the job sends nothing.
-- Turn it off: SELECT cron.unschedule('sweep-dispatch');  and delete the secret.
DO $migration$
BEGIN
  IF (SELECT count(*) FROM pg_available_extensions WHERE name IN ('pg_cron', 'pg_net')) < 2 THEN
    RAISE NOTICE 'sweep dispatch skipped: pg_cron and pg_net are not both available';
    RETURN;
  END IF;

  -- Checked against pg_extension, not IF NOT EXISTS: Supabase re-runs its grant script on a CREATE EXTENSION
  -- that is skipped, and for an already enabled pg_cron it fails with "dependent privileges exist".
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    CREATE EXTENSION pg_cron WITH SCHEMA pg_catalog;
    GRANT USAGE ON SCHEMA cron TO postgres;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    -- Its objects always go to its own `net` schema; `extensions` keeps its registration out of `public`.
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
      CREATE EXTENSION pg_net WITH SCHEMA extensions;
    ELSE
      CREATE EXTENSION pg_net;
    END IF;
  END IF;

  -- Not a schema the Data API serves, and no role but the owner has USAGE on it.
  CREATE SCHEMA IF NOT EXISTS ops_private;

  -- BEGIN function
  CREATE OR REPLACE FUNCTION ops_private.dispatch_sweeper() RETURNS bigint
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $function$
  DECLARE
    token text;
  BEGIN
    SELECT pg_catalog.btrim(s.decrypted_secret, E' \t\r\n') INTO token
      FROM vault.decrypted_secrets s WHERE s.name = 'github_sweep_dispatch_token';
    IF token IS NULL OR token = '' THEN
      RETURN NULL;
    END IF;
    RETURN net.http_post(
      url := 'https://api.github.com/repos/zain2983/lead-lifecycle-pipeline/actions/workflows/sweeper.yml/dispatches',
      body := '{"ref":"main"}'::jsonb,
      headers := pg_catalog.jsonb_build_object(
        'Accept', 'application/vnd.github+json',
        'Authorization', 'Bearer ' || token,
        'Content-Type', 'application/json',
        'User-Agent', 'lead-lifecycle-pipeline-sweep-dispatch',
        'X-GitHub-Api-Version', '2026-03-10'
      ),
      timeout_milliseconds := 10000
    );
  END
  $function$;
  REVOKE ALL ON FUNCTION ops_private.dispatch_sweeper() FROM PUBLIC;
  -- END function

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION ops_private.dispatch_sweeper() FROM anon, authenticated;
  END IF;

  -- pg_net's queue holds each request's headers, the token included, until its worker sends it (seconds).
  -- Supabase grants the API roles access to `net`; no Data API path reaches it, but take reading away anyway.
  -- Guarded: a REVOKE on a table pg_net does not have would fail the whole migration.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    IF pg_catalog.to_regclass('net.http_request_queue') IS NOT NULL THEN
      REVOKE SELECT ON net.http_request_queue FROM anon, authenticated;
    END IF;
    IF pg_catalog.to_regclass('net._http_response') IS NOT NULL THEN
      REVOKE SELECT ON net._http_response FROM anon, authenticated;
    END IF;
  END IF;
  -- A named job: scheduling the same name again replaces it. Five minutes off GitHub's own 7-59/10.
  PERFORM cron.schedule('sweep-dispatch', '2-59/10 * * * *', 'SELECT ops_private.dispatch_sweeper()');
END
$migration$;

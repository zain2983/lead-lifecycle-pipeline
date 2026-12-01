-- Retention for banner consent rows (PLAN Phase 14.1). A banner answer is stored for every visit, so
-- `consent_record` grows with traffic, and it was append-only with no exception: once a visit without a lead
-- is deleted, its consent rows describe nothing and could never be removed.
--
-- The one exception: a DELETE of a row that (1) belongs to no lead, (2) names a visit that no longer exists,
-- (3) names a visit no lead refers to, and (4) is more than a day old. Such a row is the reason behind no
-- routing decision. UPDATE and TRUNCATE are still refused, and so is every other DELETE.

CREATE FUNCTION "guard_consent_record"() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.lead_id IS NULL
       AND OLD.session_id IS NOT NULL
       AND OLD.recorded_at < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM public.attribution_session s WHERE s.id = OLD.session_id)
       AND NOT EXISTS (SELECT 1 FROM public.lead l WHERE l.session_id = OLD.session_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION '% is append-only: % is refused', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END $$;

DROP TRIGGER "consent_record_append_only" ON "consent_record";
CREATE TRIGGER "consent_record_append_only" BEFORE UPDATE OR DELETE ON "consent_record"
  FOR EACH ROW EXECUTE FUNCTION "guard_consent_record"();

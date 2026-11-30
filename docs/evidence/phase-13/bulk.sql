-- 200,000 synthetic leads over 400 days with their consent, CRM changes, conversions and ledger rows.
INSERT INTO site (id, key, name, domain, vertical, time_zone, sensitive)
VALUES ('00000000-0000-4000-8000-000000000013', 'explain-bulk', 'Synthetic bulk', 'explain-bulk.example.com',
        'b2b_saas', 'UTC', false);
CREATE TEMP TABLE bulk ON COMMIT DROP AS
  SELECT i, gen_random_uuid() AS lead_id, now() - (i % 400) * interval '1 day' - (i % 1440) * interval '1 minute' AS at
    FROM generate_series(1, 200000) AS i;
INSERT INTO lead (id, site_id, source, browser_event_id, email, submission, submitted_at, submitted_time_zone, submitted_at_local,
                  hubspot_target_portal_id, hubspot_portal_id, hubspot_contact_id)
  SELECT lead_id, '00000000-0000-4000-8000-000000000013', 'web_form', gen_random_uuid(), 'bulk' || (i % 190000) || '@example.com',
         CASE WHEN i % 3 = 0 THEN '{}'::jsonb ELSE '{"gclid":"synthetic-gclid-bulk"}'::jsonb END, at, 'UTC',
         to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'), 990000000001,
         CASE WHEN i % 50 <> 0 THEN 990000000001 END, CASE WHEN i % 50 <> 0 THEN i END
    FROM bulk;
INSERT INTO consent_record (lead_id, ad_storage, analytics_storage, ad_user_data, ad_personalization, gpc, source, recorded_at)
  SELECT lead_id, 'granted', 'granted', 'granted', 'granted', i % 12 = 0, 'form', at FROM bulk;
-- Four changes per lead; one of them a sales stage.
INSERT INTO crm_event (dedupe_key, portal_id, subscription_id, subscription_type, object_id, property_name,
                       property_value, event_id, occurred_at, change_source, attempt_number, raw_payload, lead_id)
  SELECT 'v1:' || encode(sha256(convert_to('bulk|' || i || '|' || n, 'UTF8')), 'hex'), 990000000001, 1,
         'contact.propertyChange', i, CASE WHEN n = 1 THEN 'lifecyclestage' ELSE 'hs_lead_status' END,
         CASE WHEN n = 1 THEN 'salesqualifiedlead' ELSE 'OPEN' END, i * 4 + n, at + n * interval '1 hour',
         'CRM_UI', 0, '{}', lead_id
    FROM bulk, generate_series(1, 4) AS n;
INSERT INTO conversion_event (lead_id, event_id, action, tier, recorded_by, crm_event_id, event_time,
                              routing_decision, rule_version)
  SELECT b.lead_id, encode(sha256(convert_to(b.lead_id || '|sql', 'UTF8')), 'hex'), 'sql_accepted', 'primary',
         'person', c.id, c.occurred_at, '{}', 'routing-1'
    FROM bulk b JOIN crm_event c ON c.lead_id = b.lead_id AND c.property_name = 'lifecyclestage'
   WHERE b.i % 20 <> 0;
INSERT INTO delivery_status (conversion_event_id, destination, state, reason, rule_version, updated_at)
  SELECT e.id, d.destination,
         CASE WHEN d.destination = 'meta' THEN 'not_sent_policy'
              WHEN hashtext(e.event_id) % 200 = 0 THEN 'unknown' ELSE 'accepted' END::delivery_state,
         CASE WHEN d.destination = 'meta' THEN 'no_own_click_id'
              WHEN hashtext(e.event_id) % 200 = 0 THEN 'timeout' END,
         CASE WHEN d.destination = 'meta' THEN 'routing-1' END, e.event_time
    FROM conversion_event e JOIN lead l ON l.id = e.lead_id
   CROSS JOIN (VALUES ('google'::ad_destination), ('meta'::ad_destination)) AS d(destination)
   WHERE l.site_id = '00000000-0000-4000-8000-000000000013'
     AND NOT (d.destination = 'meta' AND hashtext(e.event_id) % 500 = 0);
INSERT INTO delivery_attempt (conversion_event_id, destination, attempt_number, mode, request_redacted,
                              http_status, status, error_class, started_at, finished_at)
  SELECT s.conversion_event_id, s.destination, 1, 'ingest', '{}',
         CASE WHEN s.state = 'accepted' THEN 200 END, s.state,
         CASE WHEN s.state = 'unknown' THEN 'transient' END, s.updated_at, s.updated_at
    FROM delivery_status s JOIN conversion_event e ON e.id = s.conversion_event_id
    JOIN lead l ON l.id = e.lead_id
   WHERE l.site_id = '00000000-0000-4000-8000-000000000013' AND s.destination = 'google';
ANALYZE;

-- Question: which sales stage changes of the last 7 days made no conversion?
-- Read it as: many are policy (not a person's change, already counted). A sudden run of them after a quiet
-- week means the mapping or the worker broke: `ops reconcile` gives each one its reason.
-- Index it justifies: crm_event_occurred_at_idx. See README.md.
SELECT c.id, c.portal_id, c.subscription_type, c.property_name, c.property_value, c.change_source,
       c.occurred_at
  FROM crm_event c
 WHERE c.occurred_at >= now() - interval '7 days'
   AND c.property_name IN ('lifecyclestage', 'dealstage')
   AND c.property_value IN ('marketingqualifiedlead', 'salesqualifiedlead', 'closedwon')
   AND NOT EXISTS (SELECT 1 FROM conversion_event e WHERE e.crm_event_id = c.id)
 ORDER BY c.occurred_at DESC
 LIMIT 100;

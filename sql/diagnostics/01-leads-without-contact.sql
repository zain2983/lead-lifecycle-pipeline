-- Question: which web-form leads never got a HubSpot contact, though the form writes to HubSpot?
-- Read it as: a short list is normal (repeat submissions, jobs still waiting). `ops reconcile` says which.
-- Index it justifies: lead_submitted_at_idx. See README.md.
SELECT l.id, l.submitted_at, l.hubspot_target_portal_id
  FROM lead l
 WHERE l.submitted_at >= now() - interval '7 days'
   AND l.submitted_at < now() - interval '15 minutes'
   AND l.source = 'web_form'
   AND l.hubspot_target_portal_id IS NOT NULL
   AND l.hubspot_contact_id IS NULL
   AND l.pii_purged_at IS NULL
 ORDER BY l.submitted_at DESC
 LIMIT 100;

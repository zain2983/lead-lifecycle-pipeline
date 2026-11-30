-- Question: is one person's conversion about to count twice (two leads, same email, same action)?
-- Read it as: a repeat form submission makes a second website `lead`. It is a real second submission, but
-- a platform counting leads sees two. Decide per account whether that is wanted.
-- Index it justifies: none beyond lead_email_idx and the (lead, action) unique index. See README.md.
-- Emails are never selected.
SELECT array_agg(l.id ORDER BY l.submitted_at) AS lead_ids, l.site_id, e.action, count(*) AS conversions
  FROM lead l
  JOIN conversion_event e ON e.lead_id = l.id
 WHERE l.email IS NOT NULL
   AND l.submitted_at >= now() - interval '7 days'
 GROUP BY l.site_id, l.email, e.action
HAVING count(DISTINCT l.id) > 1
 ORDER BY conversions DESC
 LIMIT 50;

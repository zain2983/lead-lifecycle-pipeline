-- Question: for each site and day, what share of web-form leads carry any ad click ID?
-- Read it as: the first query to run when conversions drop. A fall on one site on one day points at the
-- install (redirect, tag, form), not at the ad platforms (docs/qa/verify-install.md).
-- Index it justifies: lead_submitted_at_idx (shared with 01). See README.md.
SELECT date_trunc('day', l.submitted_at, 'UTC') AS day, s.key AS site, count(*) AS leads,
       count(*) FILTER (
         WHERE l.submission ?| ARRAY['gclid', 'gbraid', 'wbraid', 'fbclid', 'fbc', 'msclkid', 'ttclid']
            OR coalesce(v.gclid, v.gbraid, v.wbraid, v.fbclid, v.fbc, v.msclkid, v.ttclid) IS NOT NULL) AS with_click_id,
       count(*) FILTER (WHERE l.session_id IS NULL) AS without_session
  FROM lead l
  JOIN site s ON s.id = l.site_id
  LEFT JOIN attribution_session v ON v.id = l.session_id
 WHERE l.submitted_at >= now() - interval '14 days'
   AND l.source = 'web_form'
 GROUP BY 1, 2
 ORDER BY 1 DESC, 2;

-- Question: how do the consent answers of web-form leads split by day, and how often is GPC set?
-- Read it as: `unspecified` jumping means the banner stopped updating consent.
-- Index it justifies: none (one was measured and not added). See README.md.
SELECT date_trunc('day', c.recorded_at, 'UTC') AS day, c.ad_user_data, count(*) AS answers,
       count(*) FILTER (WHERE c.gpc) AS with_gpc
  FROM consent_record c
 WHERE c.recorded_at >= now() - interval '14 days'
 GROUP BY 1, 2
 ORDER BY 1 DESC, 2;

-- Question: what did the platforms refuse or leave unanswered in the last 7 days, by error class?
-- Read it as: one class appearing on one day usually has one cause (an expired token is `auth`).
-- Index it justifies: delivery_attempt_started_at_idx. See README.md.
SELECT date_trunc('day', a.started_at, 'UTC') AS day, a.destination, a.status,
       coalesce(a.error_class, '-') AS error_class, a.http_status, count(*) AS sends
  FROM delivery_attempt a
 WHERE a.started_at >= now() - interval '7 days'
   AND a.status IN ('rejected', 'unknown', 'partial')
 GROUP BY 1, 2, 3, 4, 5
 ORDER BY 1 DESC, sends DESC;

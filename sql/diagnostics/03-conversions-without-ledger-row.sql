-- Question: which conversions have no delivery state at one of the two destinations?
-- Read it as: right after a stage change this is normal for a few seconds. Older rows need a queued job;
-- without one the reconciliation calls them unexplained.
-- Index it justifies: conversion_event_event_time_idx. See README.md.
SELECT e.id, e.action, e.event_time, d.destination
  FROM conversion_event e
 CROSS JOIN (VALUES ('google'::ad_destination), ('meta'::ad_destination)) AS d(destination)
 WHERE e.event_time >= now() - interval '7 days'
   AND e.event_time < now() - interval '15 minutes'
   AND NOT EXISTS (SELECT 1 FROM delivery_status s
                    WHERE s.conversion_event_id = e.id AND s.destination = d.destination)
 ORDER BY e.event_time DESC
 LIMIT 100;

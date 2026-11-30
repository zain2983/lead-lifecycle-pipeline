-- Question: which deliveries have been waiting or unanswered for more than a day?
-- Read it as: `pending: waiting_for_credentials` is expected while an account isn't connected. `unknown`
-- means the platform may or may not have the event: never resend by hand.
-- Index it justifies: none beyond delivery_status_state_destination_idx. See README.md.
SELECT s.conversion_event_id, s.destination, s.state, s.reason, s.updated_at
  FROM delivery_status s
 WHERE s.state IN ('pending', 'unknown')
   AND s.updated_at < now() - interval '1 day'
 ORDER BY s.updated_at
 LIMIT 100;

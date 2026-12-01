# 0017. One HubSpot budget per account and process, and one read per stage change

- **Status:** accepted; run offline only (fakes and mock servers)
- **Date:** 2026-12-01
- **Changes:** ADR 0002's queues (adds `conversion-record`); no routing rule changes (`routing-3` stays)

## Context

The load test ([phase 14](../evidence/phase-14/load.md)) found that the HubSpot limiter did nothing, because
every job made a new client with an empty window; that no client read `Retry-After`; and that a run made many
HubSpot requests per lead, since each destination's job read the same contact again.

## Decisions

### The limit

- One limiter per HubSpot account **per process**, shared by every client of the account, token refreshes
  included. Installs, whose portal isn't known yet, share one of their own.
- A request holds a slot until one window after its answer, so no window can hold more than the budget at
  HubSpot's end, whatever the network does. The price is one round trip per slot and window.
- `HUBSPOT_RATE_LIMIT` (`requests/milliseconds`) is a process's share; the default is `50/10000`. Processes
  don't coordinate: with several of them, the account's budget has to be divided by hand.

### `Retry-After`

- All five clients read it, as seconds or an HTTP date, cut at a day. The error class doesn't change.
- A HubSpot 429's wait also holds back the account's other requests. A request sits out at most 60 s; a longer
  wait goes back to the queue with the job.
- pg-boss takes no delay with a failure, so a job with a wait is failed and its retry then moved later
  (`queue/settle.ts`). If the process dies between those two steps, the queue's own backoff applies.

### One read per stage change

- A stage change makes **one** job, on `conversion-record`. It records the conversion, reads the contact once
  and sends one `send` job to each configured destination's queue. A website `lead` does the same through a
  `fan_out` job, because the web process doesn't know which destinations the worker has.
- A destination that isn't configured (the site doesn't list it, Microsoft or TikTok without credentials, or no
  Google action of that name) gets its `destination_not_configured` ledger row there: no job, no read. Google
  and Meta without credentials still get a job and wait (ADR 0016).
- The sends use the click values stored on the conversion (`crm_clicks`): click IDs only, removed by a privacy
  deletion. A send more than 24 hours after the read reads again, and so does one after `ops redeliver`.
- A deal change reads the deal and then its contact. The first change of a contact with no lead here also reads
  the contact to make the lead.

## Consequences

- A CRM click value edited between a change and its send, within 24 hours, isn't used.
- A website `lead` fanned out before its contact is stamped is sent with the form's and the visit's values, and
  reads nothing. The new contact would hold copies of them.
- One stuck record job holds that contact's later changes for **every** destination; before, it held them per
  destination. Delivery failures still hold back one destination only.
- Jobs queued on a destination's queue by the earlier version are still handled.
- Deploy: apply the migration before any process runs this code.

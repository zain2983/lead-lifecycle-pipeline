# Ticket triage v3: linear-time checks (not deployed, not gated)

**Status: built and checked offline only.** No series, gate, promotion or live check was run: the deploy step needs
the Sim CLI's stored login, which sits in the main checkout; copying it was refused by the permission classifier and
was not worked around. One Gemini call was made (quota check, HTTP 200). Version 2 stays the running version.

- Source: [`sim/ticket-triage-v3`](../../../sim/ticket-triage-v3/); only `functions/context.js` and
  `functions/policy.js` differ from version 2 (a test compares the rest file for file).
- [`01-offline-check.txt`](01-offline-check.txt): 199 recorded answers (rebuilt from the recorded proposals, because
  the raw answers were not kept) plus 26 variants repeating a ticket string: 225 runs, identical context and
  decisions in version 2 and version 3. Script: [`scripts/offline-check.mjs`](scripts/offline-check.mjs).
- Tests: 12 hostile shapes of 400,000 characters each, in an answer, in a ticket (policy) and in a ticket (context),
  each under one second; the T1/T2 `it.fails` tests now run against version 3 as normal tests and still pin
  versions 1 and 2.

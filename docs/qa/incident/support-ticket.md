# Support ticket draft (not sent)

**Draft only.** Written for the simulated incident. There is no live ad account, nothing was sent, and the
evidence comes from local fakes. In a real case, replace every bracket and attach real files.

---

**To:** Google Ads support
**Subject:** Missing click IDs for [2 days] because of a redirect on our side: please advise on bidding
**Account:** [customer ID] · **Campaigns:** [names] · **Time zone:** [account time zone]

**Summary.** From [2026-11-26 00:00] to [2026-11-27 23:59] UTC, a redirect on our website removed the query
string from ad landing URLs. `gclid` did not reach our pages, so we could not store it or upload offline
conversions for those clicks. The fault was ours. It is fixed and verified.

**Impact.** [41] leads and [67] recorded conversion events from those click dates have no click ID. Our
estimate is that about [58] would normally have carried one (Google and Meta together; we can't split them).

**Evidence attached.**

1. Redirect log lines: the request with `gclid`, and the redirect target without it (one healthy, one broken,
   one fixed). `access-log-excerpt.txt`
2. Daily counts of ad visits redirected without the query. `access-log-excerpt.txt`
3. Daily share of leads with a click ID. `click-capture.txt`
4. Our reconciliation for the affected dates. `report-broken-days-at-the-end.md`

**Questions.**

1. Should we apply a data exclusion for these dates so automated bidding ignores them? If so, which campaigns
   and which exact window do you recommend?
2. Can you confirm from your side whether auto-tagging added `gclid` to the final URLs in this window?
3. Is there any supported way to credit these conversions without a stored click ID? We do not want to upload
   anything that your policies or our users' consent do not allow.

**What we are not asking.** We are not reporting a fault in your service.

**Contact and urgency.** [name], [email]. Normal priority: the leak has stopped.

---

Notes for whoever sends it:

- "Data exclusion" is a Google Ads bidding setting for tracking outages. **UNVERIFIED** here: check the current
  help page and the account before relying on it.
- Redact emails, phone numbers and full click IDs in attachments unless support asks for a specific one.

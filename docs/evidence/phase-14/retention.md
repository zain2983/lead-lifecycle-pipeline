# Retention on run 2's data

Made with `node --import tsx src/load/after-retention.ts 41 91` (in `apps/worker`) on the database run 2
left behind. Sizes are after `VACUUM (FULL, ANALYZE)`: what the rows need, without the space updates and
deletes leave behind. "41 days later" moves the retention job's clock, not the database's.

**The first attempt failed** and is why the output has two parts. It deleted 1,499 visits, then stopped at
`consent_record is append-only: DELETE is refused`: the query chose rows older than a day by the job's
clock (moved forward), and the trigger protects rows younger than a day by the database's clock. One refused
row fails the whole statement. Fixed: the query now asks both clocks. So the second attempt reports
0 visits deleted at day 41; the 1,499 had already gone (27,602 before, 26,103 after).

## Before anything was deleted (first attempt)

```text
## As the run left it

Database 294.4 MB.

| Table | Rows | MB | MB per 10,000 leads |
| --- | --- | --- | --- |
| pgboss.job | 154743 | 105.9 | 43.9 |
| public.delivery_attempt | 51384 | 47.2 | 19.6 |
| public.conversion_event | 49949 | 33.9 | 14.1 |
| public.identifier | 96480 | 26.4 | 11.0 |
| public.lead | 24120 | 16.3 | 6.8 |
| public.crm_event | 31481 | 14.0 | 5.8 |
| public.delivery_status | 99870 | 13.1 | 5.5 |
| public.consent_record | 51722 | 10.2 | 4.2 |
| public.attribution_session | 27602 | 10.0 | 4.2 |
| public.delivery_check | 19963 | 8.4 | 3.5 |
| public.reconciliation_row | 953 | 0.3 | 0.1 |
```

## Second attempt, with the fix

```text

## As the run left it

Database 294.1 MB.

| Table | Rows | MB | MB per 10,000 leads |
| --- | --- | --- | --- |
| pgboss.job | 154743 | 105.9 | 43.9 |
| public.delivery_attempt | 51384 | 47.2 | 19.6 |
| public.conversion_event | 49949 | 33.9 | 14.1 |
| public.identifier | 96480 | 26.4 | 11.0 |
| public.lead | 24120 | 16.3 | 6.8 |
| public.crm_event | 31481 | 14.0 | 5.8 |
| public.delivery_status | 99870 | 13.1 | 5.5 |
| public.consent_record | 51722 | 10.2 | 4.2 |
| public.attribution_session | 26103 | 9.7 | 4.0 |
| public.delivery_check | 19963 | 8.4 | 3.5 |
| public.reconciliation_row | 953 | 0.3 | 0.1 |

Retention as of 41 days later took 0.2 s:
`{"applied":true,"heartbeats":0,"reconciliationRuns":0,"visitsWithoutLead":0,"visitsOverCap":0,"consentOfDeletedVisits":1407,"finishedJobs":154598,"leadPersonalData":0,"databaseMegabytes":294}`

## 41 days later

Database 188.3 MB.

| Table | Rows | MB | MB per 10,000 leads |
| --- | --- | --- | --- |
| public.delivery_attempt | 51384 | 47.2 | 19.6 |
| public.conversion_event | 49949 | 33.9 | 14.1 |
| public.identifier | 96480 | 26.4 | 11.0 |
| public.lead | 24120 | 16.3 | 6.8 |
| public.crm_event | 31481 | 14.0 | 5.8 |
| public.delivery_status | 99870 | 13.1 | 5.5 |
| public.consent_record | 50315 | 9.9 | 4.1 |
| public.attribution_session | 26103 | 9.7 | 4.0 |
| public.delivery_check | 19963 | 8.4 | 3.5 |
| pgboss.job | 145 | 0.3 | 0.1 |
| public.reconciliation_row | 953 | 0.3 | 0.1 |

Retention as of 91 days later took 0.2 s:
`{"applied":true,"heartbeats":0,"reconciliationRuns":0,"visitsWithoutLead":8093,"visitsOverCap":0,"consentOfDeletedVisits":7606,"finishedJobs":0,"leadPersonalData":0,"databaseMegabytes":188}`

## 91 days later

Database 183.5 MB.

| Table | Rows | MB | MB per 10,000 leads |
| --- | --- | --- | --- |
| public.delivery_attempt | 51384 | 47.2 | 19.6 |
| public.conversion_event | 49949 | 33.9 | 14.1 |
| public.identifier | 96480 | 26.4 | 11.0 |
| public.lead | 24120 | 16.3 | 6.8 |
| public.crm_event | 31481 | 14.0 | 5.8 |
| public.delivery_status | 99870 | 13.1 | 5.5 |
| public.consent_record | 42709 | 8.5 | 3.5 |
| public.delivery_check | 19963 | 8.4 | 3.5 |
| public.attribution_session | 18010 | 6.6 | 2.7 |
| pgboss.job | 145 | 0.3 | 0.1 |
| public.reconciliation_row | 953 | 0.3 | 0.1 |
```

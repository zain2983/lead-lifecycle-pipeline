# Load run, seed 1

**Every platform here is a mock server on this machine. No number below is a HubSpot, Meta or Google
response, and none says how fast those platforms are.**

Started 2026-12-01T02:45:32.321Z, commit 5c8380b, Apple M2 Pro, 10 CPUs, 16 GB, Node v26.5.0.
`pnpm scenario load --events 50000 --seed 1 --workers 4 --concurrency 4`
Total 1404.6 s. Click dates 2026-11-25 to 2026-11-30.

## Volume

|          | Visits with a session | Leads | HubSpot changes | Conversion events |
| -------- | --------------------- | ----- | --------------- | ----------------- |
| planned  |                       | 24256 |                 | 50000             |
| recorded | 27631                 | 24256 | 31465           | 49941             |

Visits simulated: 35488.

## Throughput by stage

| Stage                                              | Unit    | Count | Seconds | Per second | Busy seconds | Per busy second |
| -------------------------------------------------- | ------- | ----- | ------- | ---------- | ------------ | --------------- |
| intake: visits and forms                           | visits  | 35488 | 64.6    | 549        |              |                 |
| workers: contact upserts and website lead sends    | jobs    | 81790 | 365.4   | 224        | 335          | 244             |
| intake: HubSpot changes                            | changes | 31465 | 52.8    | 596        |              |                 |
| workers: stage conversions, sends and status polls | jobs    | 73142 | 886.3   | 83         | 871          | 84              |

Time compression: 943 waits for a retry and 19950 follow-up delays were skipped.

## Jobs finished per minute (UTC)

| Minute | Queue             | Jobs |
| ------ | ----------------- | ---- |
| 02:46  | conversion-google | 1562 |
| 02:46  | conversion-meta   | 1805 |
| 02:46  | hubspot-upsert    | 2425 |
| 02:47  | conversion-google | 4319 |
| 02:47  | conversion-meta   | 5024 |
| 02:47  | hubspot-upsert    | 7038 |
| 02:48  | conversion-google | 4389 |
| 02:48  | conversion-meta   | 5652 |
| 02:48  | hubspot-upsert    | 9287 |
| 02:49  | conversion-google | 6457 |
| 02:49  | conversion-meta   | 7832 |
| 02:49  | hubspot-upsert    | 4797 |
| 02:50  | conversion-google | 7412 |
| 02:50  | conversion-meta   | 3943 |
| 02:51  | conversion-google | 4930 |
| 02:52  | conversion-google | 4918 |
| 02:53  | conversion-google | 200  |
| 02:53  | conversion-meta   | 221  |
| 02:54  | conversion-google | 1144 |
| 02:54  | conversion-meta   | 1186 |
| 02:55  | conversion-google | 1343 |
| 02:55  | conversion-meta   | 1468 |
| 02:56  | conversion-google | 1250 |
| 02:56  | conversion-meta   | 1306 |
| 02:57  | conversion-google | 1225 |
| 02:57  | conversion-meta   | 1314 |
| 02:58  | conversion-google | 1523 |
| 02:58  | conversion-meta   | 1634 |
| 02:59  | conversion-google | 1855 |
| 02:59  | conversion-meta   | 2048 |
| 03:00  | conversion-google | 1685 |
| 03:00  | conversion-meta   | 1817 |
| 03:01  | conversion-google | 1991 |
| 03:01  | conversion-meta   | 2138 |
| 03:02  | conversion-google | 1721 |
| 03:02  | conversion-meta   | 1806 |
| 03:03  | conversion-google | 2771 |
| 03:03  | conversion-meta   | 2977 |
| 03:04  | conversion-google | 3559 |
| 03:04  | conversion-meta   | 3747 |
| 03:05  | conversion-google | 3867 |
| 03:05  | conversion-meta   | 4339 |
| 03:06  | conversion-google | 4757 |
| 03:06  | conversion-meta   | 5289 |
| 03:07  | conversion-google | 8966 |
| 03:07  | conversion-meta   | 172  |
| 03:08  | conversion-google | 3823 |

## Job time

| Queue             | Kind       | State     | Jobs  | Retried | Retries | p50 ms | p95 ms |
| ----------------- | ---------- | --------- | ----- | ------- | ------- | ------ | ------ |
| conversion-google | crm_change | completed | 31451 | 320     | 338     | 304    | 954.6  |
| conversion-google | crm_change | created   | 4     | 0       | 0       |        |        |
| conversion-google | crm_change | failed    | 10    | 0       | 0       | 94.6   | 435.5  |
| conversion-google | poll       | completed | 19880 | 0       | 0       | 76.8   | 153.2  |
| conversion-google | send       | completed | 24324 | 307     | 315     | 134.2  | 302.8  |
| conversion-google | send       | failed    | 2     | 0       | 0       | 355.3  | 553.6  |
| conversion-meta   | crm_change | completed | 31450 | 103     | 107     | 292.5  | 909.9  |
| conversion-meta   | crm_change | created   | 3     | 0       | 0       |        |        |
| conversion-meta   | crm_change | failed    | 12    | 0       | 0       | 235.5  | 727.5  |
| conversion-meta   | send       | completed | 24249 | 55      | 58      | 122.1  | 244.9  |
| conversion-meta   | send       | failed    | 7     | 0       | 0       | 79.1   | 103.9  |
| hubspot-upsert    |            | completed | 23547 | 125     | 125     | 79.4   | 170.9  |

## Failed attempts, by queue and error class

| Queue             | Error class or name | Attempts |
| ----------------- | ------------------- | -------- |
| conversion-google | bad_data            | 12       |
| conversion-google | rate_limited        | 420      |
| conversion-google | transient           | 233      |
| conversion-meta   | bad_data            | 19       |
| conversion-meta   | rate_limited        | 115      |
| conversion-meta   | transient           | 50       |
| hubspot-upsert    | HubSpotApiError     | 2        |
| hubspot-upsert    | WebLeadUpsertError  | 123      |

Their messages (digits replaced by N):

| Message                                                                                                                                                   | Times |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| google validate_only: HTTP N, RESOURCE_EXHAUSTED, Mock rate_limited: injected by the mock server                                                          | 212   |
| google ingest: HTTP N, RESOURCE_EXHAUSTED, Mock rate_limited: injected by the mock server                                                                 | 208   |
| google ingest: HTTP N, UNAVAILABLE, Mock server_error: injected by the mock server                                                                        | 117   |
| meta: HTTP N, code N, Mock rate_limited: injected by the mock server                                                                                      | 115   |
| HubSpot upsert unknown: POST /crm/objects/N-N/contacts/batch/upsert: outcome unknown (HubSpot answered N: {"status":"error","message":"Mock server_error: | 112   |
| google validate_only: HTTP N, UNAVAILABLE, Mock server_error: injected by the mock server                                                                 | 106   |
| meta: HTTP N, code N, Mock server_error: injected by the mock server                                                                                      | 49    |
| hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msclkid,consent_ad_user  | 21    |
| hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msclkid,consent_ad_user_ | 9     |
| HubSpot upsert failed: N {"status":"error","message":"Mock bad_data: injected by the mock server","correlationId":"N-mock-N-N-N","cate                    | 6     |
| google validate_only: no response within N ms                                                                                                             | 6     |
| HubSpot upsert unknown: POST /crm/objects/N-N/contacts/batch/upsert: outcome unknown (no response within N ms)                                            | 5     |
| google ingest: no response within N ms                                                                                                                    | 4     |
| POST /crm/objects/N-N/contacts/batch/read -> N: {"status":"error","message":"Mock bad_data: injected by the mock server","correlationId":"N-mock-N        | 2     |
| meta: no response within N ms                                                                                                                             | 1     |

## Dead-letter queues

| Queue                 | Class    | Message                                                                                                                               | Jobs |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msc  | 8    |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_mscl | 3    |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/N-N/N?properties=amount,dealstage&associations=contacts&archived=false -> N: {"status":"error","mess    | 1    |
| conversion-meta-dlq   | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msc  | 13   |
| conversion-meta-dlq   | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_mscl | 6    |

Jobs held behind a failed job of the same key:

| Queue             | Jobs |
| ----------------- | ---- |
| conversion-google | 4    |
| conversion-meta   | 3    |

## Delivery ledger

| Destination | State           | Reason                                                      | Rows  |
| ----------- | --------------- | ----------------------------------------------------------- | ----- |
| google      | accepted        |                                                             | 19377 |
| google      | not_sent_policy | no_own_click_id                                             | 17576 |
| google      | not_sent_policy | no_click_id                                                 | 7408  |
| google      | not_sent_policy | consent_denied                                              | 3002  |
| google      | not_sent_policy | consent_unspecified                                         | 2430  |
| google      | partial         | PARTIAL_SUCCESS: PROCESSING_ERROR_REASON_CLICK_NOT_FOUND xN | 65    |
| google      | pending         | recorded                                                    | 4     |
| google      | rejected        | FAILED: PROCESSING_ERROR_REASON_INVALID_GCLID xN            | 56    |
| google      | rejected        | HTTP N                                                      | 13    |
| meta        | accepted        |                                                             | 11084 |
| meta        | not_sent_policy | no_own_click_id                                             | 24945 |
| meta        | not_sent_policy | no_click_id                                                 | 7404  |
| meta        | not_sent_policy | sensitive_website_event                                     | 2193  |
| meta        | not_sent_policy | consent_denied                                              | 1825  |
| meta        | not_sent_policy | consent_unspecified                                         | 1502  |
| meta        | not_sent_policy | gpc_no_location                                             | 962   |
| meta        | pending         | recorded                                                    | 12    |
| meta        | rejected        | HTTP N                                                      | 4     |

Attempts:

| Destination | Mode          | Status   | Error class  | HTTP | Attempts |
| ----------- | ------------- | -------- | ------------ | ---- | -------- |
| google      | ingest        | pending  |              | 200  | 19568    |
| google      | ingest        | rejected | bad_data     | 400  | 8        |
| google      | ingest        | rejected | rate_limited | 429  | 208      |
| google      | ingest        | unknown  | transient    | 503  | 117      |
| google      | ingest        | unknown  | transient    |      | 4        |
| google      | validate_only | pending  |              | 200  | 19905    |
| google      | validate_only | rejected | bad_data     | 400  | 5        |
| google      | validate_only | rejected | rate_limited | 429  | 212      |
| google      | validate_only | unknown  | transient    | 503  | 106      |
| google      | validate_only | unknown  | transient    |      | 6        |
| meta        | test_event    | accepted |              | 200  | 11084    |
| meta        | test_event    | rejected | bad_data     | 400  | 4        |
| meta        | test_event    | rejected | rate_limited | 429  | 115      |
| meta        | test_event    | unknown  | transient    | 503  | 49       |
| meta        | test_event    | unknown  | transient    |      | 1        |

## The mock servers

| Platform | Route                | Requests |
| -------- | -------------------- | -------- |
| hubspot  | property.read        | 4        |
| hubspot  | property.write       | 16       |
| hubspot  | token                | 12       |
| hubspot  | contact.batch_read   | 24028    |
| hubspot  | contact.batch_upsert | 22812    |
| hubspot  | contact.read         | 164610   |
| hubspot  | contact.update       | 28369    |
| hubspot  | deal.create          | 7174     |
| hubspot  | deal.read            | 14687    |
| meta     | events               | 11253    |
| google   | token                | 10       |
| google   | ingest               | 40139    |
| google   | status               | 19880    |

Injected faults:

| Platform | Fault                  | Requests |
| -------- | ---------------------- | -------- |
| hubspot  | server_error           | 1122     |
| hubspot  | rate_limited           | 2232     |
| hubspot  | timeout                | 49       |
| hubspot  | bad_data               | 39       |
| hubspot  | timeout_after_applying | 25       |
| meta     | rate_limited           | 115      |
| meta     | server_error           | 49       |
| meta     | bad_data               | 4        |
| meta     | timeout                | 1        |
| meta     | timeout_after_applying | 1        |
| google   | rate_limited           | 620      |
| google   | server_error           | 323      |
| google   | bad_data               | 19       |
| google   | timeout                | 16       |
| google   | timeout_after_applying | 8        |

Contract violations (requests refused for their shape):

none

| Check                                         | Value |
| --------------------------------------------- | ----- |
| Meta rows `accepted` in the ledger            | 11084 |
| distinct events the mock Meta stored          | 11084 |
| Meta events sent to the mock again            | 1     |
| Google events with a request ID in the ledger | 19498 |
| distinct transactions the mock Google took    | 19498 |
| Google transactions sent to the mock again    | 71    |
| rows with two accepted attempts               | 0     |

## Database size

| Table                      | Rows   | MB before | MB after | of it indexes | MB after VACUUM FULL |
| -------------------------- | ------ | --------- | -------- | ------------- | -------------------- |
| pgboss.job                 | 154970 | 0.1       | 159.2    | 70.8          | 106.0                |
| public.delivery_attempt    | 51392  | 0.0       | 48.7     | 6.5           | 47.2                 |
| public.conversion_event    | 49941  | 0.1       | 37.2     | 13.4          | 33.9                 |
| public.identifier          | 97024  | 0.0       | 30.4     | 17.2          | 26.6                 |
| public.lead                | 24256  | 0.1       | 21.2     | 9.3           | 16.4                 |
| public.delivery_status     | 99862  | 0.0       | 17.0     | 7.3           | 13.1                 |
| public.crm_event           | 31465  | 0.0       | 16.1     | 7.8           | 13.9                 |
| public.consent_record      | 51887  | 0.0       | 11.3     | 5.9           | 10.2                 |
| public.attribution_session | 27631  | 0.0       | 10.8     | 2.5           | 10.1                 |
| public.delivery_check      | 19880  | 0.0       | 9.3      | 3.0           | 8.3                  |
| pgboss.instance            | 8      | 0.0       | 0.1      | 0.0           | 0.0                  |
| pgboss.queue               | 9      | 0.0       | 0.1      | 0.0           | 0.0                  |
| public.site                | 2      | 0.0       | 0.1      | 0.0           | 0.1                  |
| pgboss.version             | 1      | 0.0       | 0.1      | 0.0           | 0.0                  |
| public.oauth_token         | 1      | 0.0       | 0.0      | 0.0           | 0.0                  |
| public._prisma_migrations  | 12     | 0.0       | 0.0      | 0.0           | 0.0                  |
| **whole database**         |        | 9.8       | 371.0    |               | 294.6                |

## Commands on the result

| Command                          | Exit | Seconds | Peak memory (MB) |
| -------------------------------- | ---- | ------- | ---------------- |
| ops reconcile                    | 1    | 2.1     | 584              |
| ops trace --sample 10 --read-crm | 1    | 5.1     | 420              |

Peak memory of one worker process: 273 MB.

# Load run, seed 2

**Every platform here is a mock server on this machine. No number below is a HubSpot, Meta or Google
response, and none says how fast those platforms are.**

Started 2026-12-01T03:16:19.165Z, commit 2a74f44, Apple M2 Pro, 10 CPUs, 16 GB, Node v26.5.0.
`pnpm scenario load --events 50000 --seed 2 --workers 4 --concurrency 4`
Total 1127.6 s. Click dates 2026-11-25 to 2026-11-30.

## Volume

|          | Visits with a session | Leads | HubSpot changes | Conversion events |
| -------- | --------------------- | ----- | --------------- | ----------------- |
| planned  |                       | 24120 |                 | 50002             |
| recorded | 27602                 | 24120 | 31481           | 49949             |

Visits simulated: 35377.

## Throughput by stage

| Stage                                              | Unit    | Count | Seconds | Per second | Busy seconds | Per busy second |
| -------------------------------------------------- | ------- | ----- | ------- | ---------- | ------------ | --------------- |
| intake: visits and forms                           | visits  | 35377 | 57.4    | 616        |              |                 |
| workers: contact upserts and website lead sends    | jobs    | 81300 | 272.5   | 298        | 255          | 319             |
| intake: HubSpot changes                            | changes | 31481 | 35.4    | 889        |              |                 |
| workers: stage conversions, sends and status polls | jobs    | 73364 | 728.4   | 101        | 682          | 108             |

Time compression: 919 waits for a retry and 20028 follow-up delays were skipped.

## Jobs finished per minute (UTC)

| Minute | Queue             | Jobs  |
| ------ | ----------------- | ----- |
| 03:17  | conversion-google | 3107  |
| 03:17  | conversion-meta   | 3739  |
| 03:17  | hubspot-upsert    | 4976  |
| 03:18  | conversion-google | 5520  |
| 03:18  | conversion-meta   | 6447  |
| 03:18  | hubspot-upsert    | 8980  |
| 03:19  | conversion-google | 7097  |
| 03:19  | conversion-meta   | 8450  |
| 03:19  | hubspot-upsert    | 9490  |
| 03:20  | conversion-google | 10144 |
| 03:20  | conversion-meta   | 5484  |
| 03:20  | hubspot-upsert    | 1     |
| 03:21  | conversion-google | 7865  |
| 03:22  | conversion-google | 548   |
| 03:22  | conversion-meta   | 572   |
| 03:23  | conversion-google | 1887  |
| 03:23  | conversion-meta   | 1932  |
| 03:24  | conversion-google | 2074  |
| 03:24  | conversion-meta   | 2259  |
| 03:25  | conversion-google | 1897  |
| 03:25  | conversion-meta   | 2143  |
| 03:26  | conversion-google | 1853  |
| 03:26  | conversion-meta   | 2042  |
| 03:27  | conversion-google | 2349  |
| 03:27  | conversion-meta   | 2650  |
| 03:28  | conversion-google | 2886  |
| 03:28  | conversion-meta   | 3056  |
| 03:29  | conversion-google | 2783  |
| 03:29  | conversion-meta   | 3122  |
| 03:30  | conversion-google | 3364  |
| 03:30  | conversion-meta   | 4129  |
| 03:31  | conversion-google | 4497  |
| 03:31  | conversion-meta   | 4879  |
| 03:32  | conversion-google | 7331  |
| 03:32  | conversion-meta   | 4693  |
| 03:33  | conversion-google | 7253  |
| 03:34  | conversion-google | 3165  |

## Job time

| Queue             | Kind       | State     | Jobs  | Retried | Retries | p50 ms | p95 ms |
| ----------------- | ---------- | --------- | ----- | ------- | ------- | ------ | ------ |
| conversion-google | crm_change | completed | 31452 | 309     | 321     | 258.2  | 625.2  |
| conversion-google | crm_change | created   | 9     | 0       | 0       |        |        |
| conversion-google | crm_change | failed    | 20    | 1       | 1       | 223.6  | 537.4  |
| conversion-google | poll       | completed | 19963 | 0       | 0       | 64.1   | 123.6  |
| conversion-google | send       | completed | 24174 | 279     | 280     | 106.9  | 236.1  |
| conversion-google | send       | failed    | 11    | 0       | 0       | 70     | 127    |
| conversion-meta   | crm_change | completed | 31454 | 92      | 93      | 254.4  | 598.7  |
| conversion-meta   | crm_change | created   | 4     | 0       | 0       |        |        |
| conversion-meta   | crm_change | failed    | 23    | 0       | 0       | 128.7  | 344.3  |
| conversion-meta   | send       | completed | 24108 | 76      | 76      | 99.1   | 193.9  |
| conversion-meta   | send       | failed    | 12    | 0       | 0       | 73     | 154.4  |
| hubspot-upsert    |            | completed | 23447 | 147     | 148     | 66.2   | 150.9  |

## Failed attempts, by queue and error class

| Queue             | Error class or name | Attempts |
| ----------------- | ------------------- | -------- |
| conversion-google | bad_data            | 31       |
| conversion-google | rate_limited        | 401      |
| conversion-google | transient           | 201      |
| conversion-meta   | bad_data            | 35       |
| conversion-meta   | rate_limited        | 111      |
| conversion-meta   | transient           | 58       |
| hubspot-upsert    | HubSpotApiError     | 8        |
| hubspot-upsert    | WebLeadUpsertError  | 140      |

Their messages (digits replaced by N):

| Message                                                                                                                                                   | Times |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| google validate_only: HTTP N, RESOURCE_EXHAUSTED, Mock rate_limited: injected by the mock server                                                          | 207   |
| google ingest: HTTP N, RESOURCE_EXHAUSTED, Mock rate_limited: injected by the mock server                                                                 | 194   |
| HubSpot upsert unknown: POST /crm/objects/N-N/contacts/batch/upsert: outcome unknown (HubSpot answered N: {"status":"error","message":"Mock server_error: | 126   |
| meta: HTTP N, code N, Mock rate_limited: injected by the mock server                                                                                      | 111   |
| google ingest: HTTP N, UNAVAILABLE, Mock server_error: injected by the mock server                                                                        | 97    |
| google validate_only: HTTP N, UNAVAILABLE, Mock server_error: injected by the mock server                                                                 | 93    |
| meta: HTTP N, code N, Mock server_error: injected by the mock server                                                                                      | 56    |
| hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msclkid,consent_ad_user  | 36    |
| hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msclkid,consent_ad_user_ | 25    |
| POST /crm/objects/N-N/contacts/batch/read -> N: {"status":"error","message":"Mock bad_data: injected by the mock server","correlationId":"N-mock-N        | 8     |
| HubSpot upsert failed: N {"status":"error","message":"Mock bad_data: injected by the mock server","correlationId":"N-mock-N-N-N","cate                    | 7     |
| HubSpot upsert unknown: POST /crm/objects/N-N/contacts/batch/upsert: outcome unknown (no response within N ms)                                            | 7     |
| google ingest: no response within N ms                                                                                                                    | 6     |
| google validate_only: no response within N ms                                                                                                             | 5     |
| hubspot: GET /crm/objects/N-N/N-N/N?properties=amount,dealstage&associations=contacts&archived=false -> N: {"status":"error","message":"Mock bad_data:    | 5     |

## Dead-letter queues

| Queue                 | Class    | Message                                                                                                                               | Jobs |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msc  | 15   |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_mscl | 13   |
| conversion-google-dlq | bad_data | hubspot: GET /crm/objects/N-N/N-N/N?properties=amount,dealstage&associations=contacts&archived=false -> N: {"status":"error","mess    | 3    |
| conversion-meta-dlq   | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_msc  | 21   |
| conversion-meta-dlq   | bad_data | hubspot: GET /crm/objects/N-N/contacts/N?properties=click_gclid,click_gbraid,click_wbraid,click_fbclid,click_fbc,click_fbp,click_mscl | 12   |
| conversion-meta-dlq   | bad_data | hubspot: GET /crm/objects/N-N/N-N/N?properties=amount,dealstage&associations=contacts&archived=false -> N: {"status":"error","mess    | 2    |

Jobs held behind a failed job of the same key:

| Queue             | Jobs |
| ----------------- | ---- |
| conversion-google | 9    |
| conversion-meta   | 4    |

## Delivery ledger

| Destination | State           | Reason                                                      | Rows  |
| ----------- | --------------- | ----------------------------------------------------------- | ----- |
| google      | accepted        |                                                             | 19476 |
| google      | not_sent_policy | no_own_click_id                                             | 17481 |
| google      | not_sent_policy | no_click_id                                                 | 7351  |
| google      | not_sent_policy | consent_denied                                              | 3098  |
| google      | not_sent_policy | consent_unspecified                                         | 2376  |
| google      | partial         | PARTIAL_SUCCESS: PROCESSING_ERROR_REASON_CLICK_NOT_FOUND xN | 55    |
| google      | pending         | recorded                                                    | 21    |
| google      | pending         | rate_limited: HTTP N                                        | 1     |
| google      | rejected        | FAILED: PROCESSING_ERROR_REASON_INVALID_GCLID xN            | 67    |
| google      | rejected        | HTTP N                                                      | 9     |
| meta        | accepted        |                                                             | 10970 |
| meta        | not_sent_policy | no_own_click_id                                             | 25084 |
| meta        | not_sent_policy | no_click_id                                                 | 7349  |
| meta        | not_sent_policy | sensitive_website_event                                     | 2087  |
| meta        | not_sent_policy | consent_denied                                              | 1846  |
| meta        | not_sent_policy | consent_unspecified                                         | 1558  |
| meta        | not_sent_policy | gpc_no_location                                             | 1013  |
| meta        | pending         | recorded                                                    | 23    |
| meta        | rejected        | HTTP N                                                      | 5     |

Attempts:

| Destination | Mode          | Status   | Error class  | HTTP | Attempts |
| ----------- | ------------- | -------- | ------------ | ---- | -------- |
| google      | ingest        | pending  |              | 200  | 19663    |
| google      | ingest        | rejected | bad_data     | 400  | 6        |
| google      | ingest        | rejected | rate_limited | 429  | 194      |
| google      | ingest        | unknown  | transient    | 503  | 97       |
| google      | ingest        | unknown  | transient    |      | 6        |
| google      | validate_only | pending  |              | 200  | 19966    |
| google      | validate_only | rejected | bad_data     | 400  | 3        |
| google      | validate_only | rejected | rate_limited | 429  | 207      |
| google      | validate_only | unknown  | transient    | 503  | 93       |
| google      | validate_only | unknown  | transient    |      | 5        |
| meta        | test_event    | accepted |              | 200  | 10970    |
| meta        | test_event    | rejected | bad_data     | 400  | 5        |
| meta        | test_event    | rejected | rate_limited | 429  | 111      |
| meta        | test_event    | unknown  | transient    | 503  | 56       |
| meta        | test_event    | unknown  | transient    |      | 2        |

## The mock servers

| Platform | Route                | Requests |
| -------- | -------------------- | -------- |
| hubspot  | property.read        | 4        |
| hubspot  | property.write       | 16       |
| hubspot  | token                | 12       |
| hubspot  | contact.batch_read   | 23945    |
| hubspot  | contact.batch_upsert | 22716    |
| hubspot  | contact.read         | 164692   |
| hubspot  | contact.update       | 28267    |
| hubspot  | deal.create          | 7206     |
| hubspot  | deal.read            | 14740    |
| meta     | events               | 11144    |
| google   | token                | 8        |
| google   | ingest               | 40240    |
| google   | status               | 19963    |

Injected faults:

| Platform | Fault                  | Requests |
| -------- | ---------------------- | -------- |
| hubspot  | server_error           | 1131     |
| hubspot  | rate_limited           | 2171     |
| hubspot  | bad_data               | 81       |
| hubspot  | timeout                | 52       |
| hubspot  | timeout_after_applying | 30       |
| meta     | server_error           | 56       |
| meta     | bad_data               | 5        |
| meta     | rate_limited           | 111      |
| meta     | timeout                | 2        |
| meta     | timeout_after_applying | 2        |
| google   | server_error           | 295      |
| google   | rate_limited           | 582      |
| google   | timeout                | 16       |
| google   | bad_data               | 18       |
| google   | timeout_after_applying | 10       |

Contract violations (requests refused for their shape):

none

| Check                                         | Value |
| --------------------------------------------- | ----- |
| Meta rows `accepted` in the ledger            | 10970 |
| distinct events the mock Meta stored          | 10970 |
| Meta events sent to the mock again            | 2     |
| Google events with a request ID in the ledger | 19598 |
| distinct transactions the mock Google took    | 19598 |
| Google transactions sent to the mock again    | 70    |
| rows with two accepted attempts               | 0     |

## Database size

| Table                      | Rows   | MB before | MB after | of it indexes | MB after VACUUM FULL |
| -------------------------- | ------ | --------- | -------- | ------------- | -------------------- |
| pgboss.job                 | 154743 | 0.1       | 161.8    | 71.1          | 105.9                |
| public.delivery_attempt    | 51384  | 0.0       | 48.8     | 6.5           | 47.2                 |
| public.conversion_event    | 49949  | 0.1       | 37.5     | 13.6          | 33.9                 |
| public.identifier          | 96480  | 0.0       | 30.2     | 17.1          | 26.4                 |
| public.lead                | 24120  | 0.1       | 20.8     | 9.1           | 16.3                 |
| public.delivery_status     | 99870  | 0.0       | 16.4     | 7.1           | 13.1                 |
| public.crm_event           | 31481  | 0.0       | 16.1     | 7.8           | 14.0                 |
| public.consent_record      | 51722  | 0.0       | 11.3     | 6.0           | 10.2                 |
| public.attribution_session | 27602  | 0.0       | 10.7     | 2.5           | 10.0                 |
| public.delivery_check      | 19963  | 0.0       | 9.2      | 3.0           | 8.4                  |
| pgboss.instance            | 8      | 0.0       | 0.1      | 0.0           | 0.0                  |
| public.site                | 2      | 0.0       | 0.1      | 0.0           | 0.1                  |
| pgboss.queue               | 9      | 0.0       | 0.1      | 0.0           | 0.0                  |
| pgboss.version             | 1      | 0.0       | 0.1      | 0.0           | 0.0                  |
| public.oauth_token         | 1      | 0.0       | 0.0      | 0.0           | 0.0                  |
| public._prisma_migrations  | 13     | 0.0       | 0.0      | 0.0           | 0.0                  |
| **whole database**         |        | 9.8       | 372.6    |               | 294.7                |

## Commands on the result

| Command                          | Exit | Seconds | Peak memory (MB) |
| -------------------------------- | ---- | ------- | ---------------- |
| ops reconcile                    | 0    | 5.3     | 969              |
| ops trace --sample 10 --read-crm | 0    | 4.6     | 1034             |

Peak memory of one worker process: 299 MB.

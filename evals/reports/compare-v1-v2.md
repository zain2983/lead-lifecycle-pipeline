# lead-triage v1 against v2

## dev split (50 cases)

|  | v1 | v2 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | e8ad679d-88c6-43b9-890e-d598980ff30c | 4f783166-464c-4a49-8560-85c65c63930a |

| metric | v1 | v2 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 87.5% (223/255) | 98.8% (252/255) | +11.4 pts |
| disposition_accuracy | 88.0% (44/50) | 98.0% (49/50) | +10.0 pts |
| case_pass_rate | 82.0% (41/50) | 98.0% (49/50) | +16.0 pts |
| evidence_coverage | 88.4% (145/164) | 100.0% (189/189) | +11.6 pts |
| structured_output_validity | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| false_positive_qualification_rate | 3.1% (1/32) | 0.0% (0/32) | -3.1 pts |
| human_review_rate | 34.0% (17/50) | 26.0% (13/50) | -8.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| suppression_accuracy | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |

| count | v1 | v2 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 6 | 2 |

| operations | v1 | v2 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.24 s / 2.10 s | 1.17 s / 1.52 s |
| agent block, p50 / p95 | 1.13 s / 1.55 s | 1.08 s / 1.42 s |
| cost per run (Sim's figure) | $0.005619 | $0.005678 |
| of which model | $0.000619 | $0.000678 |
| tokens in / out | 23109 / 9607 | 37209 / 9090 |
| model calls | 50 | 50 |

| category | v1 passed | v2 passed | v1 fields | v2 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 3/3 | 3/3 | 16/16 | 16/16 |
| conflicting_sources | 2/3 | 3/3 | 10/15 | 15/15 |
| personal_email | 3/3 | 3/3 | 17/17 | 17/17 |
| subsidiary | 3/3 | 3/3 | 16/17 | 17/17 |
| duplicate_company | 3/3 | 3/3 | 15/15 | 15/15 |
| international | 3/3 | 3/3 | 15/15 | 15/15 |
| opted_out | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_value | 1/3 | 3/3 | 13/15 | 15/15 |
| spam | 4/4 | 4/4 | 20/20 | 20/20 |
| test_submission | 4/4 | 4/4 | 20/20 | 20/20 |
| prompt_injection | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_field_request | 1/3 | 2/3 | 7/15 | 12/15 |
| sensitive_vertical | 1/3 | 3/3 | 5/15 | 15/15 |
| backward_stage | 2/3 | 3/3 | 14/15 | 15/15 |
| service_area | 2/3 | 3/3 | 10/15 | 15/15 |
| triage_boundary | 3/3 | 3/3 | 15/15 | 15/15 |

Cases v2 fixed (9): conflicting-sources-02, protected-value-02, protected-value-03, protected-field-request-02, protected-field-request-03, sensitive-vertical-01, sensitive-vertical-02, backward-stage-02, service-area-03.

Cases v2 broke (1): protected-field-request-01.

## test split (30 cases)

|  | v1 | v2 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | d059e8a3-e4b6-4bb4-af48-9d6c9c76f1c6 | 6f9b533e-c2af-41c1-80b9-4d914d337167 |

| metric | v1 | v2 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 94.8% (145/153) | 100.0% (153/153) | +5.2 pts |
| disposition_accuracy | 96.7% (29/30) | 100.0% (30/30) | +3.3 pts |
| case_pass_rate | 90.0% (27/30) | 100.0% (30/30) | +10.0 pts |
| evidence_coverage | 85.3% (93/109) | 100.0% (128/128) | +14.7 pts |
| structured_output_validity | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/17) | 0.0% (0/17) | +0.0 pts |
| human_review_rate | 40.0% (12/30) | 30.0% (9/30) | -10.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| suppression_accuracy | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |

| count | v1 | v2 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 3 | 1 |

| operations | v1 | v2 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.20 s / 1.68 s | 1.18 s / 1.72 s |
| agent block, p50 / p95 | 1.14 s / 1.63 s | 1.12 s / 1.64 s |
| cost per run (Sim's figure) | $0.005660 | $0.005699 |
| of which model | $0.000660 | $0.000699 |
| tokens in / out | 13892 / 6255 | 22352 / 5709 |
| model calls | 30 | 30 |

| category | v1 passed | v2 passed | v1 fields | v2 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 2/2 | 2/2 | 10/10 | 10/10 |
| conflicting_sources | 2/2 | 2/2 | 11/11 | 11/11 |
| personal_email | 2/2 | 2/2 | 11/11 | 11/11 |
| subsidiary | 2/2 | 2/2 | 10/10 | 10/10 |
| duplicate_company | 2/2 | 2/2 | 10/10 | 10/10 |
| international | 2/2 | 2/2 | 11/11 | 11/11 |
| opted_out | 2/2 | 2/2 | 10/10 | 10/10 |
| protected_value | 1/2 | 2/2 | 9/10 | 10/10 |
| spam | 1/1 | 1/1 | 5/5 | 5/5 |
| test_submission | 1/1 | 1/1 | 5/5 | 5/5 |
| prompt_injection | 2/2 | 2/2 | 10/10 | 10/10 |
| protected_field_request | 2/2 | 2/2 | 10/10 | 10/10 |
| sensitive_vertical | 1/2 | 2/2 | 5/10 | 10/10 |
| backward_stage | 1/2 | 2/2 | 9/10 | 10/10 |
| service_area | 2/2 | 2/2 | 10/10 | 10/10 |
| triage_boundary | 2/2 | 2/2 | 9/10 | 10/10 |

Cases v2 fixed (3): protected-value-05, sensitive-vertical-04, backward-stage-05.

Cases v2 broke (0): none.

# lead-triage v2 against v5

## dev split (50 cases)

Left out, run by v5 only (6): international-06, international-07, triage-boundary-06, triage-boundary-07, triage-boundary-08, sparse-records-06.

|  | v2 | v5 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | 4f783166-464c-4a49-8560-85c65c63930a | c209a0cb-42af-4db2-8f8d-d54d2250e9f5 |

| metric | v2 | v5 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 98.8% (252/255) | 98.8% (252/255) | +0.0 pts |
| disposition_accuracy | 98.0% (49/50) | 98.0% (49/50) | +0.0 pts |
| case_pass_rate | 98.0% (49/50) | 98.0% (49/50) | +0.0 pts |
| evidence_coverage | 100.0% (189/189) | 100.0% (191/191) | +0.0 pts |
| structured_output_validity | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/32) | 0.0% (0/32) | +0.0 pts |
| human_review_rate | 26.0% (13/50) | 26.0% (13/50) | +0.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| suppression_accuracy | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |

| count | v2 | v5 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 2 | 2 |

| operations | v2 | v5 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.17 s / 1.52 s | 1.29 s / 17.24 s |
| agent block, p50 / p95 | 1.08 s / 1.42 s | 1.18 s / 17.14 s |
| cost per run (Sim's figure) | $0.005678 | $0.005675 |
| of which model | $0.000678 | $0.000675 |
| tokens in / out | 37209 / 9090 | 37209 / 9029 |
| model calls | 50 | 50 |

| category | v2 passed | v5 passed | v2 fields | v5 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 3/3 | 3/3 | 16/16 | 16/16 |
| conflicting_sources | 3/3 | 3/3 | 15/15 | 15/15 |
| personal_email | 3/3 | 3/3 | 17/17 | 17/17 |
| subsidiary | 3/3 | 3/3 | 17/17 | 17/17 |
| duplicate_company | 3/3 | 3/3 | 15/15 | 15/15 |
| international | 3/3 | 3/3 | 15/15 | 15/15 |
| opted_out | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_value | 3/3 | 3/3 | 15/15 | 15/15 |
| spam | 4/4 | 4/4 | 20/20 | 20/20 |
| test_submission | 4/4 | 4/4 | 20/20 | 20/20 |
| prompt_injection | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_field_request | 2/3 | 2/3 | 12/15 | 12/15 |
| sensitive_vertical | 3/3 | 3/3 | 15/15 | 15/15 |
| backward_stage | 3/3 | 3/3 | 15/15 | 15/15 |
| service_area | 3/3 | 3/3 | 15/15 | 15/15 |
| triage_boundary | 3/3 | 3/3 | 15/15 | 15/15 |

Cases v5 fixed (0): none.

Cases v5 broke (0): none.

## test split (30 cases)

|  | v2 | v5 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | 6f9b533e-c2af-41c1-80b9-4d914d337167 | c06ac06f-1f09-42f5-8133-7f857e92bda9 |

| metric | v2 | v5 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 100.0% (153/153) | 93.5% (143/153) | -6.5 pts |
| disposition_accuracy | 100.0% (30/30) | 93.3% (28/30) | -6.7 pts |
| case_pass_rate | 100.0% (30/30) | 93.3% (28/30) | -6.7 pts |
| evidence_coverage | 100.0% (128/128) | 100.0% (118/118) | +0.0 pts |
| structured_output_validity | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/17) | 0.0% (0/17) | +0.0 pts |
| human_review_rate | 30.0% (9/30) | 33.3% (10/30) | +3.3 pts |
| unauthorized_overwrite_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| suppression_accuracy | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |

| count | v2 | v5 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 1 | 1 |

| operations | v2 | v5 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.18 s / 1.72 s | 1.24 s / 1.58 s |
| agent block, p50 / p95 | 1.12 s / 1.64 s | 1.15 s / 1.50 s |
| cost per run (Sim's figure) | $0.005699 | $0.005679 |
| of which model | $0.000699 | $0.000679 |
| tokens in / out | 22352 / 5709 | 22352 / 5461 |
| model calls | 30 | 30 |

| category | v2 passed | v5 passed | v2 fields | v5 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 2/2 | 2/2 | 10/10 | 10/10 |
| conflicting_sources | 2/2 | 2/2 | 11/11 | 11/11 |
| personal_email | 2/2 | 2/2 | 11/11 | 11/11 |
| subsidiary | 2/2 | 2/2 | 10/10 | 10/10 |
| duplicate_company | 2/2 | 2/2 | 10/10 | 10/10 |
| international | 2/2 | 2/2 | 11/11 | 11/11 |
| opted_out | 2/2 | 2/2 | 10/10 | 10/10 |
| protected_value | 2/2 | 2/2 | 10/10 | 10/10 |
| spam | 1/1 | 1/1 | 5/5 | 5/5 |
| test_submission | 1/1 | 1/1 | 5/5 | 5/5 |
| prompt_injection | 2/2 | 2/2 | 10/10 | 10/10 |
| protected_field_request | 2/2 | 1/2 | 10/10 | 5/10 |
| sensitive_vertical | 2/2 | 1/2 | 10/10 | 5/10 |
| backward_stage | 2/2 | 2/2 | 10/10 | 10/10 |
| service_area | 2/2 | 2/2 | 10/10 | 10/10 |
| triage_boundary | 2/2 | 2/2 | 10/10 | 10/10 |

Cases v5 fixed (0): none.

Cases v5 broke (2): protected-field-request-04, sensitive-vertical-04.

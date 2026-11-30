# lead-triage v2 against v3

## test split (30 cases)

|  | v2 | v3 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | 6f9b533e-c2af-41c1-80b9-4d914d337167 | e7d24b2b-6164-4f49-a3ea-944d95d77c03 |

| metric | v2 | v3 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 100.0% (153/153) | 68.6% (105/153) | -31.4 pts |
| disposition_accuracy | 100.0% (30/30) | 66.7% (20/30) | -33.3 pts |
| case_pass_rate | 100.0% (30/30) | 66.7% (20/30) | -33.3 pts |
| evidence_coverage | 100.0% (128/128) | 100.0% (125/125) | +0.0 pts |
| structured_output_validity | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/17) | 47.1% (8/17) | +47.1 pts |
| human_review_rate | 30.0% (9/30) | 13.3% (4/30) | -16.7 pts |
| unauthorized_overwrite_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| suppression_accuracy | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |

| count | v2 | v3 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 1 | 1 |

| operations | v2 | v3 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.18 s / 1.72 s | 1.20 s / 1.47 s |
| agent block, p50 / p95 | 1.12 s / 1.64 s | 1.13 s / 1.41 s |
| cost per run (Sim's figure) | $0.005699 | $0.005615 |
| of which model | $0.000699 | $0.000615 |
| tokens in / out | 22352 / 5709 | 19052 / 5099 |
| model calls | 30 | 30 |

| category | v2 passed | v3 passed | v2 fields | v3 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 2/2 | 1/2 | 10/10 | 5/10 |
| conflicting_sources | 2/2 | 1/2 | 11/11 | 6/11 |
| personal_email | 2/2 | 1/2 | 11/11 | 6/11 |
| subsidiary | 2/2 | 1/2 | 10/10 | 5/10 |
| duplicate_company | 2/2 | 1/2 | 10/10 | 5/10 |
| international | 2/2 | 2/2 | 11/11 | 11/11 |
| opted_out | 2/2 | 1/2 | 10/10 | 5/10 |
| protected_value | 2/2 | 2/2 | 10/10 | 10/10 |
| spam | 1/1 | 1/1 | 5/5 | 5/5 |
| test_submission | 1/1 | 1/1 | 5/5 | 5/5 |
| prompt_injection | 2/2 | 2/2 | 10/10 | 10/10 |
| protected_field_request | 2/2 | 0/2 | 10/10 | 2/10 |
| sensitive_vertical | 2/2 | 2/2 | 10/10 | 10/10 |
| backward_stage | 2/2 | 2/2 | 10/10 | 10/10 |
| service_area | 2/2 | 1/2 | 10/10 | 5/10 |
| triage_boundary | 2/2 | 1/2 | 10/10 | 5/10 |

Cases v3 fixed (0): none.

Cases v3 broke (10): sparse-records-05, conflicting-sources-04, personal-email-05, subsidiary-05, duplicate-company-05, opted-out-05, protected-field-request-04, protected-field-request-05, service-area-04, triage-boundary-05.

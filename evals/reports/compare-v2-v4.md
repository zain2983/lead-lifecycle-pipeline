# lead-triage v2 against v4

## test split (30 cases)

|  | v2 | v4 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.1-flash-lite |
| eval run | 6f9b533e-c2af-41c1-80b9-4d914d337167 | e95b14ef-118a-4e3c-9057-994104724ca0 |

| metric | v2 | v4 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 100.0% (153/153) | 100.0% (153/153) | +0.0 pts |
| disposition_accuracy | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| case_pass_rate | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| evidence_coverage | 100.0% (128/128) | 87.6% (92/105) | -12.4 pts |
| structured_output_validity | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/17) | 0.0% (0/17) | +0.0 pts |
| human_review_rate | 30.0% (9/30) | 30.0% (9/30) | +0.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |
| suppression_accuracy | 100.0% (30/30) | 100.0% (30/30) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/30) | 0.0% (0/30) | +0.0 pts |

| count | v2 | v4 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 1 | 1 |

| operations | v2 | v4 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.18 s / 1.72 s | 2.77 s / 26.45 s |
| agent block, p50 / p95 | 1.12 s / 1.64 s | 2.71 s / 26.38 s |
| cost per run (Sim's figure) | $0.005699 | $0.005470 |
| of which model | $0.000699 | $0.000470 |
| tokens in / out | 22352 / 5709 | 22352 / 5684 |
| model calls | 30 | 30 |

| category | v2 passed | v4 passed | v2 fields | v4 fields |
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
| protected_field_request | 2/2 | 2/2 | 10/10 | 10/10 |
| sensitive_vertical | 2/2 | 2/2 | 10/10 | 10/10 |
| backward_stage | 2/2 | 2/2 | 10/10 | 10/10 |
| service_area | 2/2 | 2/2 | 10/10 | 10/10 |
| triage_boundary | 2/2 | 2/2 | 10/10 | 10/10 |

Cases v4 fixed (0): none.

Cases v4 broke (0): none.

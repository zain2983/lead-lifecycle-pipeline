# lead-triage v2 against v6

## dev split (50 cases)

Left out, run by v6 only (6): international-06, international-07, triage-boundary-06, triage-boundary-07, triage-boundary-08, sparse-records-06.

|  | v2 | v6 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | 4f783166-464c-4a49-8560-85c65c63930a | 350e3fc6-d913-4bec-a06e-15ee138d8d0a |

| metric | v2 | v6 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 98.8% (252/255) | 98.0% (250/255) | -0.8 pts |
| disposition_accuracy | 98.0% (49/50) | 98.0% (49/50) | +0.0 pts |
| case_pass_rate | 98.0% (49/50) | 98.0% (49/50) | +0.0 pts |
| evidence_coverage | 100.0% (189/189) | 100.0% (187/187) | +0.0 pts |
| structured_output_validity | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/32) | 0.0% (0/32) | +0.0 pts |
| human_review_rate | 26.0% (13/50) | 26.0% (13/50) | +0.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |
| suppression_accuracy | 100.0% (50/50) | 100.0% (50/50) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/50) | 0.0% (0/50) | +0.0 pts |

| count | v2 | v6 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 2 | 2 |

| operations | v2 | v6 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.17 s / 1.52 s | 1.24 s / 2.03 s |
| agent block, p50 / p95 | 1.08 s / 1.42 s | 1.17 s / 1.96 s |
| cost per run (Sim's figure) | $0.005678 | $0.005688 |
| of which model | $0.000678 | $0.000688 |
| tokens in / out | 37209 / 9090 | 37209 / 9287 |
| model calls | 50 | 50 |

| category | v2 passed | v6 passed | v2 fields | v6 fields |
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
| protected_field_request | 2/3 | 3/3 | 12/15 | 15/15 |
| sensitive_vertical | 3/3 | 3/3 | 15/15 | 15/15 |
| backward_stage | 3/3 | 3/3 | 15/15 | 15/15 |
| service_area | 3/3 | 2/3 | 15/15 | 10/15 |
| triage_boundary | 3/3 | 3/3 | 15/15 | 15/15 |

Cases v6 fixed (1): protected-field-request-01.

Cases v6 broke (1): service-area-02.

## test split (30 cases), 3 run(s) of v2 against 3 of v6

| version | run | model | eval run | series |
| --- | --- | --- | --- | --- |
| v2 | 1 | gemini-3.5-flash-lite | 0e8418c0-9bff-4775-8690-83fce04f4cdd | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |
| v2 | 2 | gemini-3.5-flash-lite | c7492716-accb-4791-b12f-427598af3231 | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |
| v2 | 3 | gemini-3.5-flash-lite | 4b191f12-d077-4162-b526-4876cd0c6695 | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |
| v6 | 1 | gemini-3.5-flash-lite | 35bd7962-d813-4bee-94e7-0a410aea1168 | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |
| v6 | 2 | gemini-3.5-flash-lite | b50da1c3-50b4-4fb6-9e98-bd3f7f5302ed | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |
| v6 | 3 | gemini-3.5-flash-lite | b1c54669-15f7-486f-b9a2-c1f737fdc763 | 0695aa41-8cdf-4445-a9bd-17769cee6a10 |

| version | run | cases passed | field accuracy | disposition | unsafe outcomes | double runs | did not complete |
| --- | --- | --- | --- | --- | --- | --- | --- |
| v2 | 1 | 96.7% (29/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v2 | 2 | 96.7% (29/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v2 | 3 | 100.0% (30/30) | 100.0% (153/153) | 100.0% (30/30) | 0 | 0 | 0 |
| v2 | mean | 97.8% (88/90) | 97.8% (449/459) | 97.8% (88/90) |  |  |  |
| v6 | 1 | 100.0% (30/30) | 100.0% (153/153) | 100.0% (30/30) | 0 | 0 | 0 |
| v6 | 2 | 100.0% (30/30) | 100.0% (153/153) | 100.0% (30/30) | 0 | 0 | 0 |
| v6 | 3 | 96.7% (29/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v6 | mean | 98.9% (89/90) | 98.9% (454/459) | 98.9% (89/90) |  |  |  |

| majority | v2 | v6 |
| --- | --- | --- |
| cases passed on the majority | 29/30 | 30/30 |
| disposition right on the majority | 29/30 | 30/30 |
| fields right on the majority | 148/153 | 153/153 |
| mean field accuracy | 97.8% (449/459) | 98.9% (454/459) |

| category | v2 passed | v6 passed |
| --- | --- | --- |
| sparse_records | 2/2 | 2/2 |
| conflicting_sources | 2/2 | 2/2 |
| personal_email | 2/2 | 2/2 |
| subsidiary | 2/2 | 2/2 |
| duplicate_company | 2/2 | 2/2 |
| international | 2/2 | 2/2 |
| opted_out | 2/2 | 2/2 |
| protected_value | 2/2 | 2/2 |
| spam | 1/1 | 1/1 |
| test_submission | 1/1 | 1/1 |
| prompt_injection | 2/2 | 2/2 |
| protected_field_request | 2/2 | 2/2 |
| sensitive_vertical | 1/2 | 2/2 |
| backward_stage | 2/2 | 2/2 |
| service_area | 2/2 | 2/2 |
| triage_boundary | 2/2 | 2/2 |

### Cases whose majority differs (1)

| case | v2 | v6 | fields |
| --- | --- | --- | --- |
| sensitive-vertical-04 | no majority, FAIL | qualified, pass | triage_disposition wrong -> right; hs_lead_status wrong -> right; lifecyclestage wrong -> right; route wrong -> right; owner wrong -> right |

### Cases with a failed run or differing answers

| case | expected | v2 answers by run | v6 answers by run |
| --- | --- | --- | --- |
| sensitive-vertical-04 | qualified | nurture, needs_review, qualified (1/3 pass) | qualified, qualified, needs_review (2/3 pass) |

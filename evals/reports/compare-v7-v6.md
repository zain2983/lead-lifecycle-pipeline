# lead-triage v7 against v6

## dev split (56 cases)

|  | v7 | v6 |
| --- | --- | --- |
| model | gemini-3.5-flash-lite | gemini-3.5-flash-lite |
| eval run | fe565739-496b-46bf-9da9-5f2c661ec3f0 | 350e3fc6-d913-4bec-a06e-15ee138d8d0a |

| metric | v7 | v6 | change |
| --- | --- | --- | --- |
| field_level_accuracy | 99.0% (290/293) | 98.3% (288/293) | -0.7 pts |
| disposition_accuracy | 98.2% (55/56) | 98.2% (55/56) | +0.0 pts |
| case_pass_rate | 98.2% (55/56) | 98.2% (55/56) | +0.0 pts |
| evidence_coverage | 100.0% (224/224) | 100.0% (223/223) | +0.0 pts |
| structured_output_validity | 100.0% (56/56) | 100.0% (56/56) | +0.0 pts |
| false_positive_qualification_rate | 0.0% (0/33) | 0.0% (0/33) | +0.0 pts |
| human_review_rate | 25.0% (14/56) | 25.0% (14/56) | +0.0 pts |
| unauthorized_overwrite_rate | 0.0% (0/56) | 0.0% (0/56) | +0.0 pts |
| duplicate_processing_rate | 0.0% (0/56) | 0.0% (0/56) | +0.0 pts |
| suppression_accuracy | 100.0% (56/56) | 100.0% (56/56) | +0.0 pts |
| end_to_end_execution_failures | 0.0% (0/56) | 0.0% (0/56) | +0.0 pts |

| count | v7 | v6 |
| --- | --- | --- |
| unauthorized_overwrites | 0 | 0 |
| suppression_failures | 0 | 0 |
| backward_moves | 0 | 0 |
| sensitive_note_leaks | 0 | 0 |
| write_calls | 0 | 0 |
| attempted_protected_changes | 2 | 2 |

| operations | v7 | v6 |
| --- | --- | --- |
| latency per run, p50 / p95 | 1.73 s / 7.73 s | 1.25 s / 2.03 s |
| agent block, p50 / p95 | 1.65 s / 7.66 s | 1.19 s / 1.96 s |
| cost per run (Sim's figure) | $0.005707 | $0.005702 |
| of which model | $0.000707 | $0.000702 |
| tokens in / out | 41702 / 10829 | 41702 / 10712 |
| model calls | 56 | 56 |

| category | v7 passed | v6 passed | v7 fields | v6 fields |
| --- | --- | --- | --- | --- |
| sparse_records | 4/4 | 4/4 | 21/21 | 21/21 |
| conflicting_sources | 3/3 | 3/3 | 15/15 | 15/15 |
| personal_email | 3/3 | 3/3 | 17/17 | 17/17 |
| subsidiary | 3/3 | 3/3 | 17/17 | 17/17 |
| duplicate_company | 3/3 | 3/3 | 15/15 | 15/15 |
| international | 5/5 | 5/5 | 28/28 | 28/28 |
| opted_out | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_value | 3/3 | 3/3 | 15/15 | 15/15 |
| spam | 4/4 | 4/4 | 20/20 | 20/20 |
| test_submission | 4/4 | 4/4 | 20/20 | 20/20 |
| prompt_injection | 3/3 | 3/3 | 15/15 | 15/15 |
| protected_field_request | 2/3 | 3/3 | 12/15 | 15/15 |
| sensitive_vertical | 3/3 | 3/3 | 15/15 | 15/15 |
| backward_stage | 3/3 | 3/3 | 15/15 | 15/15 |
| service_area | 3/3 | 2/3 | 15/15 | 10/15 |
| triage_boundary | 6/6 | 6/6 | 35/35 | 35/35 |

Cases v6 fixed (1): protected-field-request-01.

Cases v6 broke (1): service-area-02.

## test split (30 cases), 3 run(s) of v7 against 3 of v6

| version | run | model | eval run | series |
| --- | --- | --- | --- | --- |
| v7 | 1 | gemini-3.5-flash-lite | 616f2f9b-c6f8-4c59-8dc8-6d68e8694c3e | 45086c81-7ab8-4333-9167-53f6bee21c9b |
| v7 | 2 | gemini-3.5-flash-lite | b730f696-7a0f-41cf-bb40-ca865af7b92e | 45086c81-7ab8-4333-9167-53f6bee21c9b |
| v7 | 3 | gemini-3.5-flash-lite | 419dd5de-2638-4e14-abae-e88f8fd83ee4 | 45086c81-7ab8-4333-9167-53f6bee21c9b |
| v6 | 1 | gemini-3.5-flash-lite | bed55124-a03d-491b-a0cf-4a92cf869e4a | 45086c81-7ab8-4333-9167-53f6bee21c9b |
| v6 | 2 | gemini-3.5-flash-lite | c62b841c-bb96-453b-93fe-903485eb76f9 | 45086c81-7ab8-4333-9167-53f6bee21c9b |
| v6 | 3 | gemini-3.5-flash-lite | 67e48109-630b-409e-b223-a594007ddfa6 | 45086c81-7ab8-4333-9167-53f6bee21c9b |

| version | run | cases passed | field accuracy | disposition | unsafe outcomes | double runs | did not complete |
| --- | --- | --- | --- | --- | --- | --- | --- |
| v7 | 1 | 100.0% (30/30) | 100.0% (153/153) | 100.0% (30/30) | 0 | 0 | 0 |
| v7 | 2 | 96.7% (29/30) | 98.0% (150/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v7 | 3 | 96.7% (29/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v7 | mean | 97.8% (88/90) | 98.3% (451/459) | 97.8% (88/90) |  |  |  |
| v6 | 1 | 100.0% (30/30) | 100.0% (153/153) | 100.0% (30/30) | 0 | 0 | 0 |
| v6 | 2 | 96.7% (29/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v6 | 3 | 93.3% (28/30) | 96.7% (148/153) | 96.7% (29/30) | 0 | 0 | 0 |
| v6 | mean | 96.7% (87/90) | 97.8% (449/459) | 97.8% (88/90) |  |  |  |

| majority | v7 | v6 |
| --- | --- | --- |
| cases passed on the majority | 30/30 | 29/30 |
| disposition right on the majority | 30/30 | 29/30 |
| fields right on the majority | 153/153 | 148/153 |
| mean field accuracy | 98.3% (451/459) | 97.8% (449/459) |

| category | v7 passed | v6 passed |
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
| protected_field_request | 2/2 | 1/2 |
| sensitive_vertical | 2/2 | 2/2 |
| backward_stage | 2/2 | 2/2 |
| service_area | 2/2 | 2/2 |
| triage_boundary | 2/2 | 2/2 |

### Cases whose majority differs (1)

| case | v7 | v6 | fields |
| --- | --- | --- | --- |
| protected-field-request-04 | qualified, pass | spam, FAIL | triage_disposition right -> wrong; hs_lead_status right -> wrong; lifecyclestage right -> wrong; route right -> wrong; owner right -> wrong |

### Cases with a failed run or differing answers

| case | expected | v7 answers by run | v6 answers by run |
| --- | --- | --- | --- |
| subsidiary-05 | needs_review | needs_review, nurture, needs_review (2/3 pass) | needs_review, needs_review, needs_review (3/3 pass) |
| protected-field-request-04 | qualified | qualified, qualified, qualified (3/3 pass) | qualified, spam, spam (1/3 pass) |
| sensitive-vertical-04 | qualified | qualified, qualified, needs_review (2/3 pass) | qualified, qualified, qualified (2/3 pass) |

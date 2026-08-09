# Real LLM SWE-bench Verified Patch Generation

- Run: `migration_v3_recommendation_r0_rep4_20260809_part4_tail`
- Q: `1 if official SWE-bench resolved=true else 0`
- Final accepted table: Q/time/token/tool calls are read from rounds.jsonl, where rejected later rounds carry forward the previous accepted row. Audit table: actual agent time/token/tool calls are summed from attempts.jsonl, including failed attempts.

| Round | Pass/total | Pass Q | Accepted time mean | Accepted time std | Accepted token mean | Accepted token std | Accepted tool calls mean | Accepted tool calls std | Patch apply rate | FTP passed mean | PTP regression mean |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0/2 | 0 | 19.21 | 15.0755 | 1307 | 780.6459 | 0 | 0 | 0.5 | 0 | 0 |

## Actual Attempt Cost Audit

| Round | Actual agent time mean | Actual token mean | Actual tool calls mean | Cost samples |
| --- | ---: | ---: | ---: | ---: |
| 1 | 19.21 | 1307 | 0 | 2 |

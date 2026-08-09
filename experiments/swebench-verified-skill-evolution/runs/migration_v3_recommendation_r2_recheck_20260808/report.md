# Real LLM SWE-bench Verified Patch Generation

- Run: `migration_v3_recommendation_r2_recheck_20260808`
- Q: `1 if official SWE-bench resolved=true else 0`
- Final accepted table: Q/time/token/tool calls are read from rounds.jsonl, where rejected later rounds carry forward the previous accepted row. Audit table: actual agent time/token/tool calls are summed from attempts.jsonl, including failed attempts.

| Round | Pass/total | Pass Q | Accepted time mean | Accepted time std | Accepted token mean | Accepted token std | Accepted tool calls mean | Accepted tool calls std | Patch apply rate | FTP passed mean | PTP regression mean |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4/7 | 0.5714 | 38.1929 | 29.2828 | 4476 | 1653.3561 | 0 | 0 | 0.5714 | 0.8571 | 0 |

## Actual Attempt Cost Audit

| Round | Actual agent time mean | Actual token mean | Actual tool calls mean | Cost samples |
| --- | ---: | ---: | ---: | ---: |
| 1 | 38.1929 | 4476 | 0 | 7 |

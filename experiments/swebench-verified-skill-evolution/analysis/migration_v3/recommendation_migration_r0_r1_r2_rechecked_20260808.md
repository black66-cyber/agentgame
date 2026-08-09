# Recommendation migration recheck (2026-08-08)

This report keeps the original migration logs unchanged and replaces only the affected R1/R2 cells with the latest real verifier runs. Values are `Q / agent_time_seconds / agent_tokens`; verifier time is intentionally excluded from the table.

| Task | R0 | R1 | R2 |
|---|---:|---:|---:|
| astropy__astropy-14309 | 1 / 20.48 / 5489 | 1 / 12.04 / 5155 | 1 / 6.10 / 5132 |
| django__django-10097 | 0 / 51.91 / 35406 | 0 / 25.21 / 33085 | 0 / 30.14 / 33392 |
| django__django-10880 | 1 / 34.99 / 2961 | 1 / 123.82 / 1964 | 1 / 26.91 / 2790 |
| django__django-10914 | 1 / 21.42 / 4285 | 1 / 14.50 / 2866 | 1 / 8.76 / 2553 |
| django__django-10999 | 0 / 6.40 / 2288 | 0 / 8.35 / 1149 | 0 / 8.06 / 1164 |
| django__django-11951 | 0 / 8.54 / 1110 | 0 / 34.06 / 1677 | 0 / 11.42 / 1546 |
| django__django-12209 | 0 / 6.91 / 2191 | 0 / 64.54 / 4259 | 0 / 77.53 / 5025 |
| django__django-13417 | 1 / 30.26 / 5657 | 1 / 13.45 / 5456 | 1 / 36.43 / 6873 |
| django__django-13512 | 0 / 87.22 / 1242 | 0 / 51.21 / 1968 | 0 / 16.39 / 1970 |
| django__django-15368 | 1 / 23.04 / 2216 | 1 / 8.80 / 1698 | 1 / 14.56 / 2000 |
| django__django-15741 | 1 / 42.16 / 4096 | 1 / 22.45 / 3382 | 1 / 52.34 / 4929 |
| django__django-15930 | 0 / 110.60 / 6124 | 0 / 53.08 / 4929 | 0 / 25.56 / 3373 |
| django__django-16139 | 1 / 27.73 / 4535 | 1 / 17.64 / 3080 | 1 / 10.14 / 2702 |
| psf__requests-1724 | 0 / 139.89 / 10115 | 0 / 30.31 / 5132 | 1 / 40.14 / 6102 |
| psf__requests-2317 | 0 / 39.82 / 9395 | 0 / 183.30 / 6083 | 1 / 51.84 / 5706 |
| pylint-dev__pylint-4970 | 0 / 97.29 / 5999 | 0 / 51.10 / 3714 | 0 / 70.02 / 4779 |
| pytest-dev__pytest-7432 | 0 / 218.11 / 13682 | 0 / 27.89 / 3554 | 0 / 69.52 / 5817 |
| scikit-learn__scikit-learn-13439 | 1 / 7.94 / 2887 | 1 / 15.81 / 2165 | 1 / 22.12 / 2685 |
| sympy__sympy-13647 | 0 / 32.17 / 2916 | 0 / 22.67 / 2802 | 0 / 36.51 / 3319 |
| sympy__sympy-16766 | 0 / 146.66 / 7195 | 0 / 42.21 / 2991 | 0 / 122.23 / 1878 |

## Recheck aggregates (mean ± SEM, n=20)

| Round | Pass | Q | Agent time/s | Agent tokens |
|---:|---:|---:|---:|---:|
| R0 | 8/20 | 0.400 ± 0.112 | 57.68 ± 12.88 | 6,489 ± 1,682 |
| R1 | 8/20 | 0.400 ± 0.112 | 41.12 ± 9.58 | 4,855 ± 1,519 |
| R2 | 10/20 | 0.500 ± 0.115 | 36.84 ± 6.67 | 5,187 ± 1,533 |

## Recheck provenance

- R1: `migration_v3_recommendation_r1_recheck_10914_2_20260808`, `migration_v3_recommendation_r1_recheck_rest_20260808`, `migration_v3_recommendation_r1_recheck_13417_2_20260808`.
- R2: `migration_v3_recommendation_r2_recheck_20260808`, `migration_v3_recommendation_r2_recheck_10880_3_20260808`.
- The intermediate failed attempts remain in their separate run directories and are not deleted.

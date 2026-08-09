# Recommendation migration R1/R2 (2026-08-08)

Agent time/token exclude verifier harness time. R1 and R2 are separate one-round runs; no carry-forward is applied.

| Task | R1 Skill | R1 Q | R1 agent time (s) | R1 tokens | R2 Skill | R2 Q | R2 agent time (s) | R2 tokens |
|---|---|---:|---:|---:|---|---:|---:|---:|
| sympy__sympy-13647 | sympy__sympy-23950 | 0 | 22.67 | 2802 | sympy__sympy-16886 | 0 | 36.51 | 3319 |
| pytest-dev__pytest-7432 | pytest-dev__pytest-7982 | 0 | 27.89 | 3554 | pytest-dev__pytest-6202 | 0 | 69.52 | 5817 |
| django__django-15741 | django__django-16429 | 1 | 22.45 | 3382 | django__django-16429 | 0 | 24.7 | 3406 |
| django__django-12209 | django__django-16429 | 0 | 64.54 | 4259 | django__django-16429 | 0 | 118.23 | 4014 |
| scikit-learn__scikit-learn-13439 | scikit-learn__scikit-learn-14141 | 1 | 15.81 | 2165 | scikit-learn__scikit-learn-14141 | 1 | 22.12 | 2685 |
| django__django-10999 | django__django-16429 | 0 | 8.35 | 1149 | django__django-16429 | 0 | 8.06 | 1164 |
| pylint-dev__pylint-4970 | pylint-dev__pylint-7080 | 0 | 51.1 | 3714 | pylint-dev__pylint-7080 | 0 | 313.37 | 4197 |
| django__django-10097 | django__django-16429 | 0 | 25.21 | 33085 | django__django-16429 | 0 | 30.14 | 33392 |
| django__django-10914 | django__django-14089 | 0 | 13.86 | 2504 | django__django-16429 | 0 | 122.12 | 2557 |
| sympy__sympy-16766 | sympy__sympy-23950 | 0 | 42.21 | 2991 | sympy__sympy-16886 | 0 | 122.23 | 1878 |
| astropy__astropy-14309 | __no_skill__ | 0 | 9.03 | 5211 | __no_skill__ | 0 | 76.47 | 5167 |
| django__django-10880 | django__django-16429 | 1 | 123.82 | 1964 | django__django-16429 | 0 | 31.62 | 2130 |
| django__django-13417 | django__django-16429 | 0 | 13.83 | 5620 | django__django-16429 | 1 | 111.66 | 5533 |
| django__django-16139 | django__django-16429 | 0 | 17.47 | 3022 | django__django-16429 | 1 | 10.14 | 2702 |
| psf__requests-2317 | psf__requests-1921 | 0 | 183.3 | 6083 | psf__requests-1921 | 1 | 51.84 | 5706 |
| django__django-15930 | django__django-16429 | 0 | 53.08 | 4929 | django__django-16429 | 0 | 25.56 | 3373 |
| psf__requests-1724 | psf__requests-1921 | 0 | 30.31 | 5132 | psf__requests-1921 | 1 | 40.14 | 6102 |
| django__django-11951 | django__django-16429 | 0 | 34.06 | 1677 | django__django-16429 | 0 | 11.42 | 1546 |
| django__django-15368 | django__django-16429 | 0 | 9.75 | 1679 | django__django-16429 | 1 | 14.56 | 2000 |
| django__django-13512 | django__django-16429 | 0 | 51.21 | 1968 | django__django-16429 | 0 | 16.39 | 1970 |

## Aggregate

| Arm | Pass | Q mean ± SEM | Agent time mean ± SEM (s) | Agent tokens mean ± SEM |
|---|---:|---:|---:|---:|
| R1 | 3/20 | 0.150 ± 0.082 | 41.00 ± 9.60 | 4845 ± 1521 |
| R2 | 6/20 | 0.300 ± 0.105 | 62.84 ± 15.92 | 4933 ± 1537 |

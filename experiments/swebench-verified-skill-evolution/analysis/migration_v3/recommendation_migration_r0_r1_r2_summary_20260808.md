# Recommendation migration R0/R1/R2 (2026-08-08)

Agent time/token exclude verifier harness time. R0 is no-skill baseline; R1/R2 are separate one-round recommendation runs with no carry-forward.

| Task | R0 Q/time/tokens | R1 Skill/Q/time/tokens | R2 Skill/Q/time/tokens |
|---|---|---|---|
| django__django-10097 | 0 / 51.91s / 35406 | django__django-16429 / 0 / 25.21s / 33085 | django__django-16429 / 0 / 30.14s / 33392 |
| django__django-10880 | 1 / 34.99s / 2961 | django__django-16429 / 1 / 123.82s / 1964 | django__django-16429 / 0 / 31.62s / 2130 |
| django__django-10914 | 1 / 21.42s / 4285 | django__django-14089 / 0 / 13.86s / 2504 | django__django-16429 / 0 / 122.12s / 2557 |
| django__django-10999 | 0 / 6.4s / 2288 | django__django-16429 / 0 / 8.35s / 1149 | django__django-16429 / 0 / 8.06s / 1164 |
| django__django-12209 | 0 / 6.91s / 2191 | django__django-16429 / 0 / 64.54s / 4259 | django__django-16429 / 0 / 118.23s / 4014 |
| django__django-15741 | 1 / 42.16s / 4096 | django__django-16429 / 1 / 22.45s / 3382 | django__django-16429 / 0 / 24.7s / 3406 |
| pytest-dev__pytest-7432 | 0 / 218.11s / 13682 | pytest-dev__pytest-7982 / 0 / 27.89s / 3554 | pytest-dev__pytest-6202 / 0 / 69.52s / 5817 |
| scikit-learn__scikit-learn-13439 | 1 / 7.94s / 2887 | scikit-learn__scikit-learn-14141 / 1 / 15.81s / 2165 | scikit-learn__scikit-learn-14141 / 1 / 22.12s / 2685 |
| pylint-dev__pylint-4970 | 0 / 97.29s / 5999 | pylint-dev__pylint-7080 / 0 / 51.1s / 3714 | pylint-dev__pylint-7080 / 0 / 313.37s / 4197 |
| sympy__sympy-13647 | 0 / 32.17s / 2916 | sympy__sympy-23950 / 0 / 22.67s / 2802 | sympy__sympy-16886 / 0 / 36.51s / 3319 |
| astropy__astropy-14309 | 1 / 20.48s / 5489 | __no_skill__ / 0 / 9.03s / 5211 | __no_skill__ / 0 / 76.47s / 5167 |
| django__django-11951 | 0 / 8.54s / 1110 | django__django-16429 / 0 / 34.06s / 1677 | django__django-16429 / 0 / 11.42s / 1546 |
| django__django-13417 | 1 / 30.26s / 5657 | django__django-16429 / 0 / 13.83s / 5620 | django__django-16429 / 1 / 111.66s / 5533 |
| django__django-13512 | 0 / 87.22s / 1242 | django__django-16429 / 0 / 51.21s / 1968 | django__django-16429 / 0 / 16.39s / 1970 |
| django__django-15368 | 1 / 23.04s / 2216 | django__django-16429 / 0 / 9.75s / 1679 | django__django-16429 / 1 / 14.56s / 2000 |
| django__django-15930 | 0 / 110.6s / 6124 | django__django-16429 / 0 / 53.08s / 4929 | django__django-16429 / 0 / 25.56s / 3373 |
| django__django-16139 | 1 / 27.73s / 4535 | django__django-16429 / 0 / 17.47s / 3022 | django__django-16429 / 1 / 10.14s / 2702 |
| psf__requests-1724 | 0 / 139.89s / 10115 | psf__requests-1921 / 0 / 30.31s / 5132 | psf__requests-1921 / 1 / 40.14s / 6102 |
| psf__requests-2317 | 0 / 39.82s / 9395 | psf__requests-1921 / 0 / 183.3s / 6083 | psf__requests-1921 / 1 / 51.84s / 5706 |
| sympy__sympy-16766 | 0 / 146.66s / 7195 | sympy__sympy-23950 / 0 / 42.21s / 2991 | sympy__sympy-16886 / 0 / 122.23s / 1878 |

## Aggregate (mean ± SEM)

| Round | Pass | Q | Agent time/s | Agent tokens |
|---|---:|---:|---:|---:|
| R0 | 8/20 | 0.400 ± 0.112 | 57.68 ± 12.88 | 6489 ± 1682 |
| R1 | 3/20 | 0.150 ± 0.082 | 41.00 ± 9.60 | 4845 ± 1521 |
| R2 | 6/20 | 0.300 ± 0.105 | 62.84 ± 15.92 | 4933 ± 1537 |

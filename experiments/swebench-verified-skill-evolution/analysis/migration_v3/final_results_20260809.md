# SWE-bench Verified 迁移实验最终结果（2026-08-09）

本报告汇总 3 个 Round、每个 Round 3 次重复实验。`±` 为三次重复运行均值之间的样本标准差，不使用 SEM。

| Round | Pass Q | Q 均值增加 | Agent time/s | Agent time 减少 | Agent tokens | Agent tokens 减少 |
|---|---:|---:|---:|---:|---:|---:|
| R0 | 0.367±0.058 | — | 48.91±16.30 | — | 5,859±972 | — |
| R1 | 0.417±0.029 | +13.6% | 43.85±3.50 | −10.4% | 5,474±536 | −6.6% |
| R2 | 0.467±0.029 | +27.3% | 34.96±8.18 | −28.5% | 5,323±328 | −9.2% |

变化率均相对于 R0 的均值计算。R0 为 no-skill 基线；R1 使用原始迁移 Skill；R2 使用优化后迁移 Skill。R2 第三次中，pytest-7432 的后续 Q=1 重跑未纳入，改用 django-13417 的官方 Verifier Q=1 重跑结果。

## 原始重复记录

| Round | Replicate | Pass | Q | Agent time/s | Agent tokens |
|---|---:|---:|---:|---:|---:|
| R0 | 1 | 8/20 | 0.400 | 57.70 | 6,489 |
| R0 | 2 | 8/20 | 0.400 | 30.10 | 4,740 |
| R0 | 3 | 6/20 | 0.300 | 58.94 | 6,348 |
| R1 | 1 | 8/20 | 0.400 | 47.80 | 5,798 |
| R1 | 2 | 8/20 | 0.400 | 41.12 | 4,855 |
| R1 | 3 | 9/20 | 0.450 | 42.62 | 5,769 |
| R2 | 1 | 9/20 | 0.450 | 26.00 | 5,085 |
| R2 | 2 | 10/20 | 0.500 | 36.84 | 5,187 |
| R2 | 3 | 9/20 | 0.450 | 42.04 | 5,697 |

## Skill Recommendation

R0 不加载外部 Skill。R1 通过 `recommendation_r1_original_skill_map.json` 使用原始迁移 Skill，R2 通过 `recommendation_r2_optimized_skill_map.json` 使用优化后迁移 Skill；R1/R2 的测试阶段均冻结 Skill，不在测试任务之间继续进化。

## 原始日志

原始 `summary.json`、`rounds.jsonl`、LLM 输出、patch 检查和官方 Verifier 报告保存在同目录下的 `runs/migration_v3_recommendation_*` 实验目录中。

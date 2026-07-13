# 现有历史日志 Pilot Audit

审计时间：2026-06-28。数据来源为当前 `server/data`，通过 `scripts/import-openclaw-data.mjs` 转换后统一聚合。

这不是正式进化实验结果。它只回答两个问题：现有日志能否进入新指标管线，以及正式实验前还缺什么。

## 数据规模

- 78 次 execution attempt；
- 59 个 subtask；
- 26 个有 execution 的总任务；
- 18 个 subtask 触发过 reject/repair；
- 只有 51 个 subtask 有可映射的满意度/Value Gate 反馈；
- 没有 frozen 对照、held-out split 或独立 replicate。

## 全量描述统计

| 指标 | 估计值 | 95% CI | n |
|---|---:|---:|---:|
| TSR_exec | 0.9831 | [0.9100, 0.9970] | 59 subtasks |
| AR_final | 0.8305 | [0.7154, 0.9052] | 59 subtasks |
| RAR | 0.7778 | [0.5479, 0.9100] | 18 repaired subtasks |
| RPR_all | 0.3220 | [0.1764, 0.4676] | 59 subtasks |
| RPR_triggered | 1.0556 | [0.8064, 1.3047] | 18 repaired subtasks |
| T_exec | 50.2248 s | [36.0704, 64.3791] | 78 attempts |
| T_repair_round | 64.5443 s | [23.8487, 105.2400] | 19 repair attempts |
| Task TSR strict | 0.9615 | [0.8111, 0.9932] | 26 tasks |
| Task AR strict | 0.6154 | [0.4253, 0.7757] | 26 tasks |

## 能确认的事

1. execution、feedback、repair 和 runtime 能成功转换为统一 observation；
2. `AR_final` 与严格总任务接受率明显不同，说明必须同时保留 subtask 和 task 两个层级；
3. repair attempt 平均时间高于全体 attempt，但区间很宽，正式实验需要更多重复；
4. 现有选择记录只能从 subtask 当前候选列表回推，无法可靠重建“选择发生时”的排序。新埋点已经改为在选择和 execution 创建时固化 Top-1、rank 与 skill version。

## 不能据此声称的事

- 不能声称 skill 进化导致 TSR/AR 增长；任务、模型、用户和初始 skill 均未控制；
- 不能画有因果含义的轮次曲线；历史任务不是固定相似任务序列；
- 不能把历史 `TSR_exec=0.9831` 当作可靠 benchmark 成绩：旧记录没有原生 `execution_success`，该值主要由状态、非空结果和 trace fallback 关键词回推；
- 不能把历史 `SSA_top1` 作为正式结果：旧数据没有选择时快照；
- 不能检验时间非劣性，因为没有 frozen 对照。

因此，这批数据只通过了“管线可用”的 pilot gate；正式结论必须等 WildClawBench 双臂运行完成后再生成。


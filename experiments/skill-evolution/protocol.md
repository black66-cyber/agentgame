# Skill 进化在线验证协议

## 1. 研究问题与假设

研究问题：当用户持续在相似任务上使用 OpenClaw 时，skill 进化是否带来更高的执行成功率和最终接受率、更少的修复轮次，同时没有不可接受的时间开销？

预注册方向性假设：

- H1：`TSR_exec` 随轮次上升；
- H2：`AR_final` 与用户满意度 `US` 随轮次上升；
- H3：平均 repair 轮数 `RPR_all` 和 `RPR_triggered` 随轮次下降；
- H4：进化组末轮优于冻结 skill 对照组；
- H5：进化组单次执行时间不劣于冻结组超过 20%，即 `T_exec_evolution / T_exec_frozen <= 1.20`；
- H6：held-out 相似任务同步改善，以排除只记住重复 prompt 的情况。

## 2. 实验设计

采用双臂、重复测量设计：

- `evolution`：正常收集反馈并更新、验证、晋升 skill；
- `frozen`：使用相同初始 skill、模型、工具和任务顺序，但禁止 skill 内容与版本变化；仍记录反馈。

推荐正式配置：

- 6 个 round；
- 每轮 10 个 Productivity Flow 总任务；
- 至少 3 个独立 replicate，论文主结果建议 5 个；
- arm 内固定模型、温度、工具、超时与初始 skill commit；
- task 顺序使用预先生成的随机种子，并在两臂间配对；
- persona 与 task 配对固定，两臂使用完全相同的 persona 决策规则；
- 每轮结束做一次 held-out checkpoint evaluation，evaluation-only 反馈不得触发 skill 更新。

为区分“重复记忆”和“可迁移进化”，同时报告：

1. `online_seen`：该轮在线交互任务；
2. `heldout_transfer`：同任务族但输入实体、日期或文件不同的 held-out 任务。

禁止用 held-out grader 的明细修改 skill。候选 skill 只有在独立 validation split 非退化后才能部署到下一轮。

## 3. Persona 模拟

persona 不直接猜测“满意”或使用关键词判断完成，而是把 grader 分数映射为稳定反馈：

- `strict_researcher`：结构性硬条件全部通过且 grader score >= 0.90 才接受；
- `data_curator`：文件集合、命名、格式和内容完整度优先，阈值 0.90；
- `operations_manager`：任何 hard constraint 失败都拒绝，否则阈值 0.85；
- `web_archivist`：覆盖率、正文完整性和资源有效性优先，阈值 0.88；
- `vision_organizer`：全部输入恰好出现一次，分类准确率阈值 0.90。

未接受时，persona 从 grader 中选择影响最大的失败 criterion，生成一条最小、可执行的 refinement instruction。每轮最多 3 次 repair；达到上限仍不合格时记录最终拒绝，不继续无限重试。

## 4. 观测单位

标准 JSONL 每行表示一次 subtask execution 及其紧随其后的用户评价。关键键为：

- 实验坐标：`experiment_id`, `arm`, `replicate`, `round_index`, `split`；
- 任务坐标：`task_id`, `benchmark_task_id`, `subtask_id`, `attempt_index`；
- 执行结果：`execution_success`, `runtime_seconds`, `grader_score`；
- 用户结果：`accepted`, `satisfaction_score`, `repair_triggered`；
- skill 选择：`recommended_skill_ids`, `system_top1_skill_id`, `selected_skill_id`, `selected_skill_rank`, `skill_version`；
- 可追溯性：`execution_id`, `feedback_id`, `started_at`, `ended_at`, `failure_reason`。

skill 推荐排名必须在选择发生时固化，不能在实验结束后用已经进化的推荐器重算。

## 5. 指标定义

设 `T` 为所有最终被评估的子任务，`M={t | K_t>0}` 为至少触发一次 repair 的子任务集合。

### 5.1 子任务执行成功率

对子任务取最后一次 execution 的有效执行标记：

`TSR_exec = (1 / |T|) * sum(z_t)`。

`z_t=1` 要求 execution 正常结束、返回有效结果且没有降级 fallback/fatal adapter error。grader 质量分和 execution 是否正常是两个不同概念，不混用。

### 5.2 最终接受率

主指标修正为：

`AR_final = (1 / |T|) * sum(y_t_final)`。

原先“接受子任务数 / repair 次数”的分子分母单位不同，数值可能大于 1，因此不使用。另报 repair recovery rate：

`RAR = (1 / |M|) * sum_{t in M}(y_t_final)`。

### 5.3 Repair 轮数

同时报告两个口径：

- `RPR_all = (1 / |T|) * sum_{t in T}(K_t)`，反映用户平均要改几轮；
- `RPR_triggered = (1 / |M|) * sum_{t in M}(K_t)`，反映一旦出错后有多难修。

没有触发 repair 时 `RPR_triggered` 记为 `null`，不人为记为 0。

### 5.4 时间成本

- `T_exec`：所有 execution attempt 的平均耗时；
- `T_repair_round`：所有 repair attempt（`attempt_index >= 2`）的平均耗时；
- `T_task`：总任务从首个 execution 开始到最终评价结束的 wall-clock 时间。

原定义仅统计 repair round，无法发现“首次执行越来越慢”的退化，因此三者一并报告。

### 5.5 Skill 选择

在发生 skill 选择且排名被固化的集合 `U` 上：

- `SSA_top1 = mean(1[system_top1_skill_id = selected_skill_id])`；
- `MR_skill = mean(selected_skill_rank)`，越小越好；
- `D_skill = 1 - SSA_top1`，越小越好。

Top-3 不作为主指标，因为用户只能从 3 个推荐项选择时它接近恒等于 1。

### 5.6 用户满意度

persona 或真实用户使用 1–5 分量表，报告：

`US = mean(satisfaction_score)`。

接受与满意度分开记录：一个结果可能勉强可接受但满意度不高。

### 5.7 总任务指标

- `Task TSR strict`：一个总任务的全部必需 subtasks 均 `z_t=1` 才记 1；
- `Task AR strict`：全部必需 subtasks 最终接受且 final evaluation 接受才记 1；
- 同时保留 subtask macro 指标，避免长任务被一个失败 subtask 完全遮蔽。

## 6. 统计与曲线

- 比例指标报告 Wilson 95% CI；
- 连续指标报告均值和基于样本标准误的 95% CI；
- 主比较使用配对的 `evolution - frozen` 首末轮变化；
- 同时报告绝对变化、相对变化和逐轮线性 slope；
- 至少 3 replicate 后再做显著性推断；单次 run 只作 pilot；
- 所有失败、超时和 missing observation 保留在分母中，不做 complete-case 删除。

## 7. 成功判定

建议将实验结论分为三档：

- `supported`：末轮 evolution 相对首轮及 frozen 均改善，held-out 同方向，且时间比不超过 1.20；
- `mixed`：质量改善但 held-out 不改善、置信区间过宽，或时间开销超过阈值；
- `not_supported`：质量无改善/退化，或主要收益来自更多重试与更长耗时。

曲线达到平衡应定义为：连续两轮主要指标变化都小于预注册最小效应（建议 TSR/AR 2 个百分点、RPR 0.1 轮），而不是凭肉眼判断“看起来平了”。

## 8. 有效性威胁与控制

- 模型/工具变化：记录模型、harness、skill commit，实验中固定；
- 任务顺序效应：两臂配对随机化，replicate 使用不同 seed；
- grader 泄漏：grader 只返回 criterion failure，不把隐藏答案写入 skill；
- persona 漂移：persona 规则版本化，temperature 设为 0 或使用确定性映射；
- 任务重复过拟合：必须报告 held-out transfer；
- task-scoped 污染：每个 replicate 使用独立 data/skills/cache 目录；
- 时间偏差：warm-up 后再计时，记录 timeout、重试和 fallback；
- 选择偏差：失败、终止、超时都进入指标分母。


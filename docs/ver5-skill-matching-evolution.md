# ver5 Skill Matching and Online Adaptive Repair Implementation

本文档对应流程图“面向即时用户反馈的 Agent Skill 在线自适应修改算法”。核心代码入口是：

- 在线反馈入口：`server/services/trace/trace.service.js` 的 `TraceService.submitFeedback()`；
- 图中算法骨架：`server/services/trace/online-skill-evolution.service.js`；
- Skill 检索匹配：`server/services/runtime/skill-match.service.js` 与 `server/services/runtime/recommend.service.js`；
- Skill Patch 生成与候选隔离：`server/services/runtime/recommend.service.js` 的 `optimizeCachedSkill()`；
- Value / DeltaV 计算：`server/services/trace/skill-value-gate.service.js`。

一次子任务反馈会在 `feedback.evolution_context` 中记录：

```json
{
  "algorithm": "online_skill_adaptive_repair_v1",
  "trace_analysis": {},
  "feedback_plan": {},
  "value_comparison": {},
  "failure_analysis": {},
  "prompt_refs": []
}
```

这样实验侧可以直接读库中反馈记录复盘每一步，而不是事后脑补进化过程。

## Flow skeleton aligned with the diagram

```text
q_t
  -> retrieve/recommend skill?
    yes: execute with recommended skill s_t^k
    no : execute with s=∅
  -> record output o_t^0, trace tau_t^0, feedback f_t^0, accept y_t^0, time/token
  -> if y_t^0 = 1:
       Trace Analyzer
       -> valuable? yes: create/distill skill -> skill pool
       -> no: terminate / metrics only
  -> if y_t^0 = 0:
       feedback processing
       -> correcting_mistake: locate error fragment
       -> selecting_alternative_strategy: compare v^- and v^+
       -> generate patch e_t^k in {add, delete, modify}
       -> safety/generalization/format/size inspection
       -> execute with candidate skill s_t^{k+1}
       -> compute DeltaV_t^k = V_t^{k+1} - V_t^k
       -> if DeltaV_t^k > 0 and user accepts: commit/promote to skill pool
       -> else: analyze failure reason and loop or keep stable skill
```

## Stable Pool and candidate boundary

The stable Skill Pool contains only `status=active` skills. Negative feedback no longer mutates an active Skill in place.

```text
stable skill
  -> LLM/heuristic minimal edit
  -> isolated candidate
  -> template/schema + safety/generalization candidate patch gate
  -> repair execution
  -> compute execution value V from Q/time/token
  -> user accept
  -> commit to stable skill
```

An internally rejected candidate or an externally rejected candidate is written to `skill_failure_pool`. A candidate cannot be returned by normal Skill retrieval.

## Matching

位置：

- `server/services/runtime/skill-match.service.js`
  - `scoreSkillAgainstTask(goal, skill)`：计算单个 Skill 对子任务的匹配画像；
  - `rankSkillsByPower(goal, skills)`：排序候选 Skill；
- `server/services/runtime/recommend.service.js`
  - `RecommendService.recommend(goal, { taskId, limit })`：返回 top-k 推荐和 `__no_skill__` 兜底；
  - `RecommendService.ensureNoSkill()`：图中的 no-skill 分支。

For task `q` and Skill `s`:

```text
a(q,s) = required trigger tags are a subset of inferred task tags
m(q,s) = a(q,s) * [0.7*m_sem + 0.3*m_tag]
P(q,s) = sqrt(Cov(q,s) * Spec(q,s))
Power(q,s) = m(q,s) * P(q,s) * value_prior(s)
```

Only Skills with `m >= 0.12` and a passing activation gate enter the candidate set. `value_prior` uses the latest committed execution value `V`, or 0.65 for an unseen Skill.

Skill Markdown may define:

```yaml
must_trigger_tags: schedule, calendar
```

These are hard activation tags, unlike ordinary descriptive tags.

## Candidate patch gate and execution value

位置：

- `server/services/trace/skill-value-gate.service.js`
  - `evaluateSkillCandidate(...)`：候选 Skill 的模版、格式、安全、泛化、大小检查；它不是 Skill 价值函数；
  - `computeSkillExecutionValue(...)`：按输出质量和成本计算第 k 轮 Skill 执行价值 `V_t^k`；
  - `compareEvolutionValue(...)`：图中“结果比较”，按相邻两轮 `Q/time/token` 计算 `DeltaV(q_t,s_t^k)`；
- `server/services/trace/trace.service.js`
  - `estimateValueGate(...)`：在线反馈时把 grader/benchmark 质量分、runtime、token usage 转成 `V_t^k`。

```text
candidate_patch_score =
  (0.3*task_relevance + 0.35*alignment + 0.35*generalization)
  * runtime_efficiency
  * size_compactness
```

Candidate patch gate 只决定候选 Skill 是否足够安全、泛化、格式正确，可以进入 repair execution 或 commit。它不作为论文中的 Skill 价值定义。

候选 Skill 必须符合统一模版：

```text
# <Concise Skill Name>
id/name/tags/skill_type/recommended_for_user_tasks/activation_condition/location
## Purpose
## When To Use
## Inputs
## Pre-Checks
## Steps
## Execution Rules
## Pitfalls
## Output Contract
## Verification
## Trace Basis
```

第 `k` 轮 Skill 的价值定义为：

```text
V_t^k = alpha * Q(tau_t^k)
        + log((c_time(tau_t^base)+epsilon)/(c_time(tau_t^k)+epsilon))
        + log((c_token(tau_t^base)+epsilon)/(c_token(tau_t^k)+epsilon))
```

其中 `Q(tau_t^k)` 表示当前执行结果的任务完成质量，优先使用 benchmark/grader 判别器分数；`c_time` 和 `c_token` 表示归一化后的时间和 token 成本。没有可用 grader 时，只能使用用户评分启发式作为 fallback，并在记录中标注 `quality_source=fallback_user_rating`。

相邻两轮结果比较定义为：

```text
DeltaV(q_t,s_t^k)
  = alpha * [Q(tau_t^{k+1}) - Q(tau_t^k)]
  + log((c_time(tau_t^k)+epsilon)/(c_time(tau_t^{k+1})+epsilon))
  + log((c_token(tau_t^k)+epsilon)/(c_token(tau_t^{k+1})+epsilon))
```

`DeltaV>0` 表示候选轮在质量/成本综合价值上优于上一轮。是否进入稳定 Skill Pool 仍需用户接受与候选 patch gate 通过。

## Trace Analyzer and feedback processing

位置：

- `server/services/trace/online-skill-evolution.service.js`
  - `analyzeTrace(...)`：图中的 Trace Analyzer，判断 trace 是否有价值；
  - `planFeedbackProcessing(...)`：区分 correcting mistake / alternative strategy，并定位错误片段或旧/新策略差异；
  - `buildPatchRequest(...)`：生成 patch LLM 调用所需输入；
  - `inspectCandidate(...)`：对候选 Skill 做安全、泛化、格式、大小检查；
  - `compareResults(...)`：封装 `compareEvolutionValue()`；
  - `analyzeFailure(...)`：图中“分析进化失败的原因”。

Prompt 位置：

| 图中节点 | Prompt 文件 | 主要调用点 |
| --- | --- | --- |
| Trace Analyzer / 判断 trace 是否有价值 | `server/prompts/trace-analyzer.prompt.js` | `OnlineSkillEvolutionService.analyzeTrace()` |
| 蒸馏 trace 创建 Skill | `server/prompts/trace-to-skill.prompt.js` | `RecommendService.generateSkillFromTrace()` |
| 根据 trace + feedback 生成 patch | `server/prompts/skill-patch.prompt.js` | `RecommendService.generateSkillRepair()`，以及 `OnlineSkillEvolutionService.buildPatchRequest()` |
| Skill 安全性、泛化性、格式、大小检查 | `server/prompts/skill-safety-generalization.prompt.js` | `OnlineSkillEvolutionService.inspectCandidate()`；确定性 gate 在 `evaluateSkillCandidate()` |
| 结果比较 V / DeltaV 解释 | `server/prompts/skill-value-comparison.prompt.js` | `OnlineSkillEvolutionService.compareResults()` |
| 分析进化失败原因 | `server/prompts/evolution-failure-analysis.prompt.js` | `OnlineSkillEvolutionService.analyzeFailure()` |

## Feedback types

Feedback is stored as one of:

- `approving_behavior`;
- `correcting_mistake`;
- `correcting_execution_failure`;
- `execution_precondition`;
- `selecting_alternative_strategy`.

Stable preference language such as “以后这类任务都……” is represented as a `(condition, aspect, value)` slot. Committing another preference with the same condition and aspect replaces the old slot instead of appending a duplicate.

当前 `TraceService.submitFeedback()` 会把三类用户反馈映射到以下分支：

- approving behavior：进入 Trace Analyzer；有复用价值则蒸馏/创建 Skill，否则只更新指标；
- correcting mistake：定位错误片段，生成最小 patch，候选执行后比较 `DeltaV`；
- selecting alternative strategy：记录 `v^-` 和 `v^+` 差异，生成条件化策略偏好 patch。

外部前置条件失败（权限、依赖、登录、文件缺失）会标记为 `execution_precondition`，不直接修改 Skill。

## Tests

The experiment test suite covers hard activation, execution-value prior ranking, candidate schema/alignment patch gate, frozen/evaluation-only behavior, failure-safe fallback handling, and commit-after-accept semantics.

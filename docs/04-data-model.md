# 04 数据模型：Task / Subtask / Skill / Trace / Feedback

这部分以后会直接影响数据库设计。MVP 先用 JSON 文件保存，但模型按数据库实体来设计。

## 代码位置与当前存储位置

领域模型定义位置：

```text
server/models/task.model.js
server/models/subtask.model.js
server/models/execution.model.js
server/models/trace.model.js
server/models/feedback.model.js
server/models/skill.model.js
server/models/skill-snapshot.model.js
server/models/plan-revision.model.js
server/models/skill-upgrade-event.model.js
```

当前 MVP JSON 存储位置：

```text
server/data/tasks.json
server/data/subtasks.json
server/data/skills.json
server/data/skill_snapshots.json
server/data/executions.json
server/data/traces.json
server/data/feedback.json
server/data/final_evaluations.json
server/data/plan_revisions.json
server/data/skill_upgrade_events.json
```

skill 源文件与任务级 cache：

```text
skills/*.SKILL.md
cache/tasks/{task_id}/skills/{skill_id}.SKILL.md
cache/tasks/{task_id}/skill_patches/{patch_id}.SKILL.md
```

以后迁移数据库时，优先把 `server/repositories/json.repository.js` 替换成数据库 repository，其他流程代码尽量不动。旧的 `apps/backend` 是 Python 参考实现，不再作为主开发入口。

## 核心判断

`Execution` 是后端服务中的 agent 执行记录。它不是前端执行，也不是 Unity 执行。前端和 Unity 只是消费 `Execution` 产生的 `Trace` 和状态。

`Trace` 是一次 Execution 内部每轮执行的可观察日志，包含：

- Thinking Summary
- Action
- Thinking-Action Mapping
- Character animation state

`Skill` 分两层：

- `global_seed`: 全局种子 skill，来源于 `skills/*.SKILL.md`，只是模板。
- `task`: 某个 Task 的任务级 skill。用户执行、反馈修改、trace 蒸馏，应该优先作用在任务级 skill 上。

`SkillSnapshot` 是某个 Task 开始或 skill 更新时，把任务级 Skill 写入 cache 的快照。用户反馈先更新 task skill/cache，不直接污染全局 seed skill。

如果推荐算法发现当前 Task 没有足够相关的 skill，会自动生成一个新的 `task` scope skill。以后可用大模型替换 MVP 的规则算法，负责：

- skill 推荐：相似度/标签/历史质量分/用户偏好
- skill 新建：没有相关 skill 时生成任务级 skill
- skill 优化：bad feedback 修复当前任务级 skill
- trace-to-skill：good trace 蒸馏成新的任务级 skill 或 skill patch

## Entity Summary

### Task

一次用户原始问题 Q 的总任务。

重要字段：

- `id`
- `question`
- `status`: `planning | running | awaiting_final_evaluation | completed | failed`
- `subtask_ids`
- `current_subtask_index`
- `current_plan_revision_id`
- `final_evaluation_id`
- `final_result`: 所有 Subtask 完成后给用户看的最终答案，不是 trace
- `global_review`
- `created_at`
- `updated_at`

关系：

- Task 1 -> N Subtask
- Task 1 -> N PlanRevision
- Task 1 -> N SkillSnapshot
- Task 1 -> N task-scope Skill
- Task 1 -> N Feedback
- Task 1 -> 0/1 FinalEvaluation

### Subtask

Task Planner 拆出来的子任务。

重要字段：

- `id`
- `task_id`
- `index`
- `goal`
- `plan_revision_id`
- `status`: `pending | skill_selection | running | waiting_feedback | completed | failed`
- `candidate_skill_ids`
- `selected_skill_id`
- `selected_skill_version`: 选择发生时的 skill 版本，供进化实验回放
- `skill_selection_log`: 每次选择时固化的推荐排名、Top-1、用户选择、rank、版本与时间；实验结束后不能用新推荐器重算
- `skill_usage_policy`: 用户指定某个 skill 必须先用时写这里
- `execution_id`
- `result`
- `user_answer`: 当前 Subtask 给用户看的答案；Execution Trace 只作为系统日志
- `summary`
- `checkpoint`
- `enhancement_tags`
- `created_at`
- `updated_at`

关系：

- Subtask N -> 1 Task
- Subtask N -> 1 PlanRevision
- Subtask N -> 0/1 selected task-scope Skill
- Subtask 1 -> 0/1 Execution
- Subtask 1 -> N Feedback

### Execution

后端 agent 对某个 Subtask 的一次执行实例。它属于 server/backend 记录，但语义上表示 `openclaw-agent` 的运行，不是前端执行，也不是 Unity 执行。

重要字段：

- `id`
- `task_id`
- `subtask_id`
- `skill_id`
- `skill_version`: execution 开始时固化的版本
- `recommended_skill_ids`
- `system_top1_skill_id`
- `selected_skill_rank`
- `actor`: 默认 `openclaw-agent`
- `status`: `running | completed | failed`
- `trace_ids`
- `started_at`
- `ended_at`
- `result`
- `error`
- `execution_success`: 有有效结果、无 fatal adapter error 且未走 fallback 才为 true
- `result_valid`
- `fallback_used`
- `execution_mode`: `http_executor | cli | llm | fallback`
- `repair_log`

关系：

- Execution N -> 1 Task
- Execution N -> 1 Subtask
- Execution N -> 1 Skill
- Execution 1 -> N Trace
- Execution 1 -> N Feedback 或 0/1 Feedback，取决于产品是否允许多次评价

### Trace

Execution 内每一轮可流式展示的思考-动作记录。

重要字段：

- `id`
- `execution_id`
- `step_index`
- `thinking_summary`
- `action`
- `character_state`
- `event_type`
- `payload`
- `created_at`

关系：

- Trace N -> 1 Execution
- Trace 可被 Trace-to-Skill 用来生成 Skill patch

### Feedback

用户对某个 Subtask 结果的评价和原因。

重要字段：

- `id`
- `task_id`
- `subtask_id`
- `execution_id`
- `rating`: `good | normal | bad`
- `reasons`
- `comment`
- `source`: `user | system_default`
- `is_explicit`: 用户是否主动提交。自动继续产生的默认 Normal 应为 `false`
- `checkpoint_status`: `ready | not_ready`
- `checkpoint_reasons`: 例如 `Does not match the subtask goal`, `Incomplete content`
- `refinement_instructions`
- `classification`
- `evolution_direction`
- `accepted`: 是否等价于 $$y_t^{(k)}=1$$
- `repair_round`: 当前 Subtask 已进入第几轮修复
- `value_gate`: 保存 $$V, \delta, M, E, C, pass$$ 等 Value Gate 结果
- `evaluation_only`: held-out 测评反馈为 true 时不允许修改 skill
- `evolution_applied`: 本条反馈是否实际触发了 skill 更新
- `satisfaction_score`: persona 或真实用户给出的 1–5 分满意度
- `grader_score`: 官方 grader 的 0–1 总分；不能用 Value Gate 分数冒充
- `persona_decision`: persona 阈值、硬约束判断和最低分 criterion 的审计记录
- `created_at`

关系：

- Feedback N -> 1 Task
- Feedback N -> 1 Subtask
- Feedback N -> 0/1 Execution
- Feedback 驱动 Skill Optimize 或 Trace-to-Skill

### PlanRevision

用户或系统生成的执行计划版本。用户点击 Edit Execution Plan 后，会保存新 revision，并重新生成当前 Task 的 subtasks。

重要字段：

- `id`
- `task_id`
- `revision_number`
- `source`: `planner | user_edit`
- `plan_text`
- `subtask_goals`
- `previous_revision_id`
- `created_at`

关系：

- PlanRevision N -> 1 Task
- PlanRevision 1 -> N Subtask

### SkillUpgradeEvent

记录 skill 升级展示所需信息。

重要字段：

- `id`
- `task_id`
- `subtask_id`
- `feedback_id`
- `skill_id`
- `mode`: `skill_optimize | trace_to_skill`
- `before_summary`
- `after_summary`
- `enhancement_tags`
- `reason`
- `source_feedback`
- `created_at`

关系：

- SkillUpgradeEvent N -> 1 Task
- SkillUpgradeEvent N -> 1 Feedback
- SkillUpgradeEvent N -> 1 Skill

### Skill

Skill 是可执行能力记录。数据库里同一张表保存两类 skill：

- `scope = global_seed`: 全局模板 skill。
- `scope = task`: 针对某个 Task 生成、复制、优化或蒸馏出来的任务级 skill。

重要字段：

- `id`
- `name`
- `description`
- `tags`
- `version`
- `scope`: `global_seed | task`
- `task_id`: task-scope skill 所属 Task
- `subtask_id`: 可选，表示为哪个 Subtask 生成
- `parent_skill_id`: 从哪个 seed/task skill 复制、优化或蒸馏而来
- `origin`: `seed | seed_snapshot | generated_for_task | feedback_optimized | trace_distilled`
- `status`: `active | archived | rejected`
- `quality_score`
- `usage_count`
- `success_rate`
- `stability`
- `avg_runtime`
- `activation_condition`
- `location`
- `source_path`
- `content`
- `algorithm_metadata`
- `created_at`
- `updated_at`

关系：

- Skill 1 -> N SkillSnapshot
- Skill 1 -> N Execution
- Skill 1 -> N child Skill，通过 `parent_skill_id`
- Task 1 -> N task-scope Skill

### SkillSnapshot

Task 级别的 skill 快照。它记录某个时间点 task-scope skill 的内容，用于执行复现、回滚和对比。

重要字段：

- `id`
- `task_id`
- `skill_id`
- `skill_version`
- `content`
- `cache_path`
- `snapshot_type`: `task_start | recommendation | feedback_optimized | trace_distilled`
- `source_skill_id`
- `subtask_id`
- `recommendation_score`
- `created_at`

关系：

- SkillSnapshot N -> 1 Task
- SkillSnapshot N -> 1 Skill
- SkillSnapshot 可被当前任务内的 feedback patch 更新

## 核心领域模型类图

```mermaid
classDiagram
  class Task {
    string id
    string question
    string status
    string[] subtask_ids
    int current_subtask_index
    string final_evaluation_id
    string final_result
    string current_plan_revision_id
    object global_review
    datetime created_at
    datetime updated_at
  }

  class Subtask {
    string id
    string task_id
    int index
    string goal
    string plan_revision_id
    string status
    string[] candidate_skill_ids
    string selected_skill_id
    object skill_usage_policy
    string execution_id
    string result
    string user_answer
    object summary
    object checkpoint
    string[] enhancement_tags
  }

  class PlanRevision {
    string id
    string task_id
    int revision_number
    string source
    string plan_text
    string[] subtask_goals
    string previous_revision_id
  }

  class Skill {
    string id
    string name
    string description
    string[] tags
    int version
    string scope
    string task_id
    string subtask_id
    string parent_skill_id
    string origin
    string status
    float quality_score
    int usage_count
    float success_rate
    float stability
    float avg_runtime
    string activation_condition
    string location
    string source_path
    string content
    object algorithm_metadata
  }

  class SkillSnapshot {
    string id
    string task_id
    string skill_id
    int skill_version
    string content
    string cache_path
    string snapshot_type
    string source_skill_id
    string subtask_id
    float recommendation_score
  }

  class Execution {
    string id
    string task_id
    string subtask_id
    string skill_id
    string actor
    string status
    string[] trace_ids
    datetime started_at
    datetime ended_at
    string result
    string error
    string[] repair_log
  }

  class Trace {
    string id
    string execution_id
    int step_index
    string thinking_summary
    string action
    string character_state
    string event_type
    object payload
    datetime created_at
  }

  class Feedback {
    string id
    string task_id
    string subtask_id
    string execution_id
    string rating
    string[] reasons
    string comment
    string source
    bool is_explicit
    string checkpoint_status
    string[] checkpoint_reasons
    string refinement_instructions
    string classification
    string evolution_direction
    bool accepted
    int repair_round
    object value_gate
  }

  class SkillUpgradeEvent {
    string id
    string task_id
    string subtask_id
    string feedback_id
    string skill_id
    string mode
    string before_summary
    string after_summary
    string[] enhancement_tags
    string reason
    object source_feedback
  }

  class FinalEvaluation {
    string id
    string task_id
    string useful
    string goal_match
    string improve_next_time
    string most_helpful
    string unnecessary_or_wrong
  }

  Task "1" --> "many" Subtask
  Task "1" --> "many" PlanRevision
  Task "1" --> "many" SkillSnapshot
  Task "1" --> "many" Feedback
  Task "1" --> "0..1" FinalEvaluation
  PlanRevision "1" --> "many" Subtask
  Subtask "1" --> "0..1" Execution
  Subtask "many" --> "0..1" Skill : selected_skill
  Skill "1" --> "many" SkillSnapshot
  Skill "1" --> "many" Skill : parent_child
  Skill "1" --> "many" Execution
  Execution "1" --> "many" Trace
  Feedback "many" --> "0..1" Execution
  Feedback "1" --> "many" SkillUpgradeEvent
```

## Suggested Database Tables

For the next backend step, use these tables:

```text
tasks
subtasks
skills
skill_snapshots
executions
traces
feedback
final_evaluations
skill_patches
plan_revisions
skill_upgrade_events
```

Recommended indexes:

```text
subtasks(task_id, index)
skill_snapshots(task_id, skill_id)
executions(task_id, subtask_id)
traces(execution_id, step_index)
feedback(task_id, subtask_id)
skills(id, version)
skills(scope, task_id)
skills(parent_skill_id)
skills(origin, status)
plan_revisions(task_id, revision_number)
skill_upgrade_events(task_id, feedback_id)
```

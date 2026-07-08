# Pomodoro Time Management Web Page Validation Flow

This document validates the end-to-end algorithm workflow with a concrete user task: build a Pomodoro-style time management web page.

## Goal

Verify this product loop:

User task -> plan/subtasks -> task skill workspace -> Top-3 recommendation -> skill selection -> skill usage policy -> execution trace -> checkpoint feedback -> skill evolution -> final evaluation -> audit log review.

## Preparation

1. Start the backend:

   ```bash
   cd server
   npm run dev
   ```

2. Open the full workflow page:

   ```text
   http://127.0.0.1:8787/
   ```

3. Keep these log files open for inspection after the run:

   ```text
   server/data/audit/runtime-audit.md
   server/data/audit/events.jsonl
   ```

`runtime-audit.md` is the human-readable review document. `events.jsonl` is the machine-readable event stream.

## Step 1: Submit The User Task

Paste this exact text into the top task input and click `提交 Q`:

```text
编写一个番茄时钟类似的时间管理网页：需要 25 分钟专注、5 分钟休息、开始/暂停/重置按钮、任务列表、完成统计，并用单页 HTML/CSS/JS 实现。
```

Expected workflow:

- A task is created.
- Seed skills are copied into `cache/tasks/{task_id}/skills/`.
- Audit log records `task_created`.
- Audit log records `skill_file_change` for newly written task skill snapshots.

## Step 2: Edit Execution Plan

Click `编辑计划`, replace the plan with these four lines, then click `保存并重新生成 Subtasks`:

```text
明确番茄时钟网页的用户需求、状态和交互边界：专注/休息计时、开始暂停重置、任务列表、统计。
设计单页网页结构：顶部状态区、圆形倒计时、控制按钮、任务输入与任务列表、今日统计。
实现 HTML/CSS/JS：计时状态机、按钮事件、任务增删与完成、localStorage 保存统计。
复核网页是否满足原始目标，并输出可直接运行的完整单页代码。
```

Expected workflow:

- Previous unfinished subtasks become `superseded`.
- A new plan revision is created.
- New subtasks are created and each gets candidate skills.
- Audit log records `plan_edited`.

## Step 3: Select A Skill

For Subtask 1, inspect `Top-3 Skill Cards`.

Recommended manual choice:

- Prefer `代码实现` / `Code Implementation` if it appears.
- If the cards show `结构化输出` first, choose it for Subtask 1 only.
- Avoid `s=empty` unless no useful task skill is shown.

Click the chosen skill card.

Expected workflow:

- Selected skill is saved to the subtask.
- A selected skill snapshot is written to:

  ```text
  cache/tasks/{task_id}/skills/{skill_id}.selected.SKILL.md
  ```

- Audit log records `skill_selected`.
- Audit log records `skill_file_change` with full before/after content for the selected snapshot.

## Step 4: Edit Skill Usage

In `Edit Skill Usage`, enter:

```text
必须先按“可运行单页网页”的目标使用该 skill：输出要围绕 HTML/CSS/JS 代码实现，不要只给产品建议。需要显式覆盖计时状态、按钮事件、任务列表和统计。
```

Click `设为必须先用`.

Expected workflow:

- Subtask receives `skill_usage_policy.mode = must_use_first`.
- Audit log records `skill_usage_updated`.

## Step 5: Execute The Subtask

Click `执行`.

During execution, watch `Execution Stream`.

Expected workflow:

- Audit log records `execution_started_by_user`.
- Audit log records backend `execution_started`.
- Each trace card is written as `trace_recorded`.
- Completion writes `execution_completed`.
- The subtask enters `waiting_feedback`.

## Step 6: Give Feedback

Use two feedback paths to cover both skill retention and repair.

For Subtask 1, choose:

- Checkpoint: `Ready for the Next Step`
- User Evaluation: `Good`
- Comment:

```text
结构清晰，需求边界完整；下一步要把输出收敛到可直接运行的单页代码。
```

Click `提交评价`.

Expected workflow:

- Feedback is saved.
- Value Gate is computed.
- Skill metrics are updated.
- Audit log records `skill_evolution`.
- Audit log records `feedback_submitted`.

For Subtask 2 or 3, intentionally choose a repair path:

- Checkpoint: `Not Ready for the Next Step`
- Reason: select `Incomplete content` if shown.
- Refinement instructions:

```text
缺少完整代码。请补齐 HTML、CSS、JavaScript，并确保开始、暂停、重置、任务完成统计都能运行。
```

- User Evaluation: `Bad`
- Comment:

```text
结果不能只描述方案，必须输出完整可运行代码，并说明每个按钮对应的状态变化。
```

Click `提交评价`.

Expected workflow:

- Current subtask returns to skill selection/re-execution.
- Current task skill is optimized or a repair draft is created.
- Audit log records the repair-oriented `skill_evolution`.
- If a skill file changes, `runtime-audit.md` includes full before and after content.

## Step 7: Continue Through All Subtasks

For each remaining subtask:

1. Select the most relevant skill card.
2. Fill `Edit Skill Usage` with a concrete instruction.
3. Click `执行`.
4. Give either Good feedback to advance, or Not Ready/Bad feedback to verify repair.

Suggested usage instructions:

```text
本轮必须输出和当前子任务直接相关的内容，不要泛化。保留番茄时钟的 25/5 分钟、按钮状态、任务列表、统计这几个约束。
```

Expected workflow:

- Each subtask produces execution traces.
- Feedback drives metrics update, repair, or trace-to-skill behavior.
- Skill Library updates show changed metrics/tags.

## Step 8: Final Evaluation

When the task status becomes `awaiting_final_evaluation`, fill:

```text
Is the final result useful?
yes

Does it match your original goal?
yes

What should be improved next time?
代码可以增加更漂亮的视觉样式和更完整的异常状态处理。

Which part feels most helpful?
把需求、实现、复核拆成多个子任务，并能按反馈更新 skill。

Which part feels unnecessary or wrong?
如果推荐到本地推荐或 PPT skill，说明匹配算法还需要继续优化。
```

Click `完成总评价`.

Expected workflow:

- Audit log records `final_evaluation_submitted`.
- Task status becomes `completed` if accepted.
- Global review summarizes feedback, trace count, and skill change records.

## What To Check In The Audit Document

Open:

```text
server/data/audit/runtime-audit.md
```

Confirm these event types appear:

- `user_interaction`: `task_created`, `plan_edited`, `skill_selected`, `skill_usage_updated`, `execution_started_by_user`, `feedback_submitted`, `final_evaluation_submitted`
- `execution_log`: `execution_started`, `trace_recorded`, `execution_completed`
- `skill_evolution`: feedback classification, Value Gate, skill update mode
- `skill_file_change`: full before/after content for task skill snapshots, selected snapshots, repaired skills, or promoted seed skills

For fast machine checks, inspect:

```text
server/data/audit/events.jsonl
```

Example filters:

```bash
rg '"type":"skill_file_change"' server/data/audit/events.jsonl
rg '"action":"feedback_submitted"' server/data/audit/events.jsonl
rg '"type":"skill_evolution"' server/data/audit/events.jsonl
```

# Pomodoro Time Management Validation Flow

This flow validates the end-to-end algorithm workflow with a concrete task: build a Pomodoro-style time management web page.

## Goal

Validate this product loop:

User task -> plan/subtasks -> task skill workspace -> Top-3 recommendation -> skill selection -> skill usage policy -> execution trace -> checkpoint feedback -> skill evolution -> final evaluation -> JSON audit log review.

## Preparation

1. Start the backend:

   ```bash
   cd server
   npm run dev
   ```
2. Open the full workflow UI:

   ```text
   http://127.0.0.1:8787/
   ```
3. Audit logs are written per backend run:

   ```text
   server/data/audit/runs/run-*.jsonl
   server/data/audit/latest-run.json
   ```

Each line in the run file is a complete JSON event. No Markdown audit document is generated.

## Step 1: Submit The User Task

Paste this task and click Submit Q:

```text
Build a Pomodoro-style time management web page. It must include a 25 minute focus timer, a 5 minute break timer, start/pause/reset controls, a task list, completion statistics, and a single-page HTML/CSS/JS implementation.
```

Expected records:

- `user_interaction` with `action=task_created`
- `skill_file_change` for task skill snapshots under `cache/tasks/{task_id}/skills/`

## Step 2: Edit Execution Plan

Click Edit Plan, replace the plan with these four lines, then save:

```text
Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.
Design the single-page structure: timer display, mode label, controls, task input, task list, and daily statistics.
Implement HTML, CSS, and JavaScript for timer state, button events, task completion, and persisted stats.
Review whether the final page satisfies the original goal and return complete runnable single-page code.
```

Expected records:

- `user_interaction` with `action=plan_edited`
- New subtasks and candidate skill IDs in task detail

## Step 3: Select A Skill

For Subtask 1, inspect Top-3 Skill Cards.

Recommended choice:

- Prefer Code Implementation if it appears.
- Otherwise choose Structured Output for the first requirement clarification step.
- Avoid `s=empty` unless no useful task skill is shown.

Expected records:

- `user_interaction` with `action=skill_selected`
- `skill_file_change` for `{skill_id}.selected.SKILL.md`

## Step 4: Edit Skill Usage

Enter this instruction:

```text
Use this skill first to produce runnable single-page HTML/CSS/JS. Do not only describe product ideas. Explicitly cover timer state, button events, task list behavior, completion stats, and persistence.
```

Click the must-use-first button.

Expected record:

- `user_interaction` with `action=skill_usage_updated`

## Step 5: Execute The Subtask

Click Execute.

Expected records:

- `user_interaction` with `action=execution_started_by_user`
- `execution_log` with `action=execution_started`
- multiple `execution_log` records with `action=trace_recorded`
- `execution_log` with `action=execution_completed`

If a real OpenClaw executor or CLI is configured, the subtask summary should show `openclaw_used=true` and `openclaw_mode=http_executor` or `openclaw_mode=cli`.

## Step 6: Give Feedback

For a positive path:

- Checkpoint: Ready for the Next Step
- Evaluation: Good
- Comment:

```text
The structure is clear. Next, keep the output focused on complete runnable single-page code.
```

Expected records:

- `skill_evolution`
- `user_interaction` with `action=feedback_submitted`

For a repair path on a later subtask:

- Checkpoint: Not Ready for the Next Step
- Evaluation: Bad
- Refinement instructions:

```text
The result is missing complete code. Please provide full HTML, CSS, and JavaScript, and make sure start, pause, reset, task completion, and statistics all work.
```

- Comment:

```text
The result cannot only describe the plan. It must output complete runnable code and explain the state changes for each button.
```

Expected records:

- `skill_evolution` with rejected feedback
- `skill_file_change` if a task skill is repaired or a repair draft is created

## Step 7: Continue Through All Subtasks

For each remaining subtask:

1. Select the most relevant skill.
2. Add a concrete must-use-first instruction.
3. Execute.
4. Submit Good feedback to advance, or Bad feedback to verify repair.

Suggested instruction:

```text
This step must only output content directly related to the current subtask. Preserve the 25/5 minute Pomodoro timing, controls, task list, and statistics constraints.
```

## Step 8: Final Evaluation

When the task reaches final evaluation, fill:

```text
Is the final result useful?
yes

Does it match your original goal?
yes

What should be improved next time?
Improve visual polish and edge-case handling.

Which part feels most helpful?
The flow splits requirements, implementation, and review into subtasks and updates skills based on feedback.

Which part feels unnecessary or wrong?
If unrelated skills are recommended, the matching algorithm needs tuning.
```

Expected record:

- `user_interaction` with `action=final_evaluation_submitted`

## Audit Checks

Open the latest run index:

```text
server/data/audit/latest-run.json
```

Then inspect the referenced `log_file`.

Useful checks:

```bash
rg '"type":"skill_file_change"' server/data/audit/runs
rg '"action":"feedback_submitted"' server/data/audit/runs
rg '"type":"skill_evolution"' server/data/audit/runs
rg '"action":"execution_completed"' server/data/audit/runs
```

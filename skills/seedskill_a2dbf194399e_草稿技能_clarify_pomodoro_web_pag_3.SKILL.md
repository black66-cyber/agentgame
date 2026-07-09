# 草稿技能：Clarify Pomodoro web pag

id: seedskill_a2dbf194399e
name: 草稿技能：Clarify Pomodoro web pag
tags: task, generated, skill, bootstrap, draft
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: 当用户任务与「Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.」相似，且没有更成熟 skill 时使用。
location: cache/generated/taskskill_d217ce9292a0.SKILL.md

## 用途

无匹配技能第一次执行后生成的任务级草稿 skill，用来承接后续用户反馈并避免继续空 skill 重跑。

## 输出要求

- 输出必须直接回答用户原始任务。
- 优先生成可执行、可修改的结构化结果。
- 不把 trace 或系统日志当作用户答案。

## 执行规则

- 先严格复述用户要完成的真实任务，再生成用户可直接使用的结果。
- 如果用户任务是日程表、计划表或时间安排，必须按时间顺序输出，并保留可被反馈修正的时间约束。
- 如果用户后续反馈了开始时间、结束时间、运动/休息/工作等偏好，下一轮必须优先把这些偏好写进日程安排。
- When clarifying or specifying a Pomodoro web page, list concrete acceptance criteria instead of only restating the goal; the result must explicitly cover focus duration, break duration, timer state transitions, control behavior, task completion, statistics, and persistence.
- When defining timer interactions, specify the required states and transitions for idle, running, paused, completed focus, and completed break; the result must make clear what start, pause, and reset do in each applicable state.
- When defining task and statistics behavior, specify how tasks are added, marked complete, counted in completion statistics, and preserved across page reloads; the result must include a persistence expectation such as localStorage when a single-page HTML/CSS/JS implementation is requested.
- Output must include a dedicated acceptance criteria section with checkable bullets for timer durations, controls, state transitions, task completion, stats, and persistence.
- Output must avoid generic completion statements unless paired with the concrete Pomodoro behaviors the user can verify in the implemented page.
- When the subtask asks to design the single-page structure for the Pomodoro page, produce implementation-ready structure instead of a plan summary; the result must name each DOM region or element group for timer display, mode label, controls, task input, task list, and daily statistics.
- When specifying page behavior, define the concrete state variables needed for implementation; the result must include variables for current mode, remaining time, running or paused state, active task data, completed task count, completed focus sessions, and any persisted task/stat data.
- When describing interactions, assign event responsibilities to the relevant controls and UI elements; the result must state what start, pause, reset, task add, task complete, and stats update handlers read, mutate, render, and persist.
- Output must include implementation-facing sections for DOM regions, state variables, and event responsibilities, with names stable enough to translate directly into HTML ids/classes and JavaScript variables/functions.
- Output must not stop at a completion statement or high-level layout description; it must provide concrete structure and behavior details a developer can implement in a single-page HTML/CSS/JS file.
- When the subtask asks to implement the Pomodoro page, return a complete runnable single-page HTML document with embedded CSS and JavaScript; the result must include the full `<!DOCTYPE html>`, `<style>`, and `<script>` needed to run directly in a browser.
- When implementing timer behavior, explicitly code state variables and button event handlers for focus mode, break mode, remaining seconds, running/paused state, start, pause, reset, focus completion, and break completion; the rendered UI must update from these states.
- When implementing tasks and statistics, explicitly code task add, task completion, completed task count, completed focus sessions, stats rendering, and localStorage save/load; the page must preserve tasks and stats across reloads.
- For implementation subtasks, output the complete HTML/CSS/JS code, not a description, checklist, or partial snippet.
- The code must visibly include and wire timer controls, task list interactions, completion statistics, and persistence so each requirement can be verified by running the page.

## 初始 Trace 依据

- 子任务目标：Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.
- 执行轨迹摘要：没有 skill 通过阈值，当前按 s=∅ 执行，并记录 trace 供后续蒸馏。 / 创建 no-skill Execution，用 trace 捕捉可复用步骤。 / 以 s=empty 执行当前子任务，并保留 trace 供后续生成 skill。 / 生成 Subtask Result、Execution Trace Summary 和系统修正记录。
- 首轮输出摘要：围绕原始目标「Build a Pomodoro-style time management web page. It must include a 25 minute focus timer, a 5 minute break timer, start/pause/reset controls, a task list, completion statistics, and a single-page HTML/CSS/JS implementation.」，本步骤完成：Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.
  使用 skill：s=∅。

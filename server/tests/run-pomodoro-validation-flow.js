import fs from "node:fs";
import path from "node:path";

const NO_SKILL_ID = "__no_skill__";
const apiBase = (process.env.API_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");
const dryRun = boolEnv("POMODORO_DRY_RUN", false);
const includeRepairCycle = boolEnv("POMODORO_INCLUDE_REPAIR", boolEnv("POMODORO_REPAIR_EXAMPLE", true));
const bootstrapSkillFromTrace = boolEnv("POMODORO_BOOTSTRAP_SKILL", true);
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS || 180000);
const pollMs = Number(process.env.TEST_POLL_MS || 1000);

const scenario = {
  name: "pomodoro_time_management_validation_flow",
  description: "End-to-end Pomodoro validation flow covering all subtasks, skill generation, repair, evolution, and final evaluation.",
  task_input: "Build a Pomodoro-style time management web page. It must include a 25 minute focus timer, a 5 minute break timer, start/pause/reset controls, a task list, completion statistics, and a single-page HTML/CSS/JS implementation.",
  edited_plan_lines: [
    "Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.",
    "Design the single-page structure: timer display, mode label, controls, task input, task list, and daily statistics.",
    "Implement HTML, CSS, and JavaScript for timer state, button events, task completion, and persisted stats.",
    "Review whether the final page satisfies the original goal and return complete runnable single-page code.",
  ],
  skill_selection_policy: [
    "Optionally execute the first subtask with s=empty so the backend can bootstrap a task skill from trace.",
    "Prefer code implementation, frontend, HTML, JavaScript, or structured-output skills for normal subtasks.",
    "After repair feedback, reuse the backend-selected repaired skill and rerun the same subtask.",
    "Every subtask must produce an execution record and accepted feedback before final evaluation.",
  ],
  subtask_instructions: [
    "Clarify concrete acceptance criteria for 25 minute focus mode, 5 minute break mode, start, pause, reset, task list completion, daily stats, and persistence.",
    "Design the single-page UI structure and state model. Prepare the implementation rather than giving generic product advice.",
    "Produce complete runnable single-page HTML/CSS/JS with timer state, button events, task list behavior, completion statistics, and localStorage persistence.",
    "Review the implementation against the original goal. Return the final complete code and note any remaining edge cases.",
  ],
  positive_feedback_by_subtask: [
    feedback("good", "The clarification is structured and concrete. Keep this skill focused on runnable Pomodoro implementation details."),
    feedback("good", "The repaired design now clearly supports a complete single-page implementation."),
    feedback("good", "The implementation step is accepted because it is focused on complete runnable HTML, CSS, JavaScript, controls, stats, and persistence."),
    feedback("good", "The final review matches the original goal and preserves the complete runnable code path."),
  ],
  repair_feedback: feedback("bad", "This is still too plan-like. The next run must move toward complete runnable single-page code and explicitly cover timer state, button events, task completion, statistics, and persistence.", {
    reasons: ["Incomplete content"],
    checkpoint_status: "not_ready",
    checkpoint_reasons: ["Incomplete content"],
    refinement_instructions: "Repair the selected skill so the next execution produces concrete implementation-ready output, not only a plan.",
  }),
  final_evaluation: {
    accepted: true,
    useful: "yes",
    goal_match: "yes",
    improve_next_time: "Improve visual polish, accessibility states, and timer edge-case handling.",
    most_helpful: "The flow executes every subtask, bootstraps or selects skills, repairs a weak step, and records skill evolution from feedback.",
    unnecessary_or_wrong: "If unrelated skills are recommended, tune the matching algorithm and skill tags.",
  },
};

const result = {
  ok: false,
  mode: dryRun ? "dry_run" : "api_flow",
  started_at: new Date().toISOString(),
  api_base: apiBase,
  include_repair_cycle: includeRepairCycle,
  bootstrap_skill_from_trace: bootstrapSkillFromTrace,
  scenario,
  interactions: [],
  subtask_runs: [],
};

try {
  if (dryRun) {
    addInteraction("dry_run_created", { note: "No backend calls were made. This file documents the complete validation flow inputs only." });
    result.ok = true;
  } else {
    await runApiFlow();
    result.ok = true;
  }
} catch (error) {
  result.ok = false;
  result.error = { name: error.name, message: error.message, stack: error.stack };
} finally {
  result.ended_at = new Date().toISOString();
  result.duration_ms = Date.parse(result.ended_at) - Date.parse(result.started_at);
  const outputPath = writeResult(result);
  console.log(JSON.stringify({
    ok: result.ok,
    mode: result.mode,
    output_path: outputPath,
    task_id: result.task_id || null,
    subtask_runs: result.subtask_runs.length,
    skill_upgrade_count: result.skill_upgrade_count ?? null,
    error: result.error?.message || null,
  }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

async function runApiFlow() {
  const status = await api("/api/llm/status");
  addInteraction("status_checked", { expected_user_action: "Confirm backend is running before starting the validation flow.", response: status });

  let detail = await api("/api/tasks", { method: "POST", body: JSON.stringify({ question: scenario.task_input }) });
  result.task_id = detail.task.id;
  addInteraction("task_created", { user_input: scenario.task_input, task_id: detail.task.id, subtask_count: detail.subtasks.length, expected_audit_event: "user_interaction:task_created" });

  const planText = scenario.edited_plan_lines.join("\n");
  detail = await api(`/api/tasks/${detail.task.id}/plan`, { method: "POST", body: JSON.stringify({ plan_text: planText }) });
  addInteraction("plan_edited", { user_input: planText, subtask_ids: detail.subtasks.map((subtask) => subtask.id), expected_audit_event: "user_interaction:plan_edited" });

  let repairCycleUsed = false;
  for (let index = 0; index < detail.subtasks.length; index += 1) {
    detail = await api(`/api/tasks/${detail.task.id}`);
    const subtask = detail.subtasks[index];
    if (!subtask) throw new Error(`Missing subtask at index ${index}`);

    const run = await runSubtaskCycle({
      detail,
      subtask,
      subtaskIndex: index,
      forceNoSkill: bootstrapSkillFromTrace && index === 0,
      instruction: scenario.subtask_instructions[index] || scenario.subtask_instructions.at(-1),
      feedbackPayload: includeRepairCycle && index === 1 ? scenario.repair_feedback : scenario.positive_feedback_by_subtask[index],
      cycleLabel: bootstrapSkillFromTrace && index === 0 ? "bootstrap" : "normal",
    });
    result.subtask_runs.push(run);
    detail = run.detail_after_feedback;

    if (run.feedback_accepted === false) {
      const repairRun = await runSubtaskCycle({
        detail,
        subtask: currentSubtask(detail),
        subtaskIndex: index,
        forceNoSkill: false,
        instruction: `${scenario.subtask_instructions[index]} Use the repaired skill and produce concrete implementation-ready output.`,
        feedbackPayload: scenario.positive_feedback_by_subtask[index],
        cycleLabel: "repair_rerun",
      });
      result.subtask_runs.push(repairRun);
      detail = repairRun.detail_after_feedback;
      repairCycleUsed = true;
    }
  }

  detail = await waitForTaskStatus(detail.task.id, ["awaiting_final_evaluation"]);
  addInteraction("all_subtasks_completed", {
    task_id: detail.task.id,
    task_status: detail.task.status,
    subtask_statuses: detail.subtasks.map((subtask) => ({ id: subtask.id, index: subtask.index, status: subtask.status })),
    final_result_preview: String(detail.task.final_result || "").slice(0, 1200),
  });

  const finalEvaluation = await api(`/api/tasks/${detail.task.id}/final-evaluation`, { method: "POST", body: JSON.stringify(scenario.final_evaluation) });
  addInteraction("final_evaluation_submitted", { task_id: detail.task.id, user_input: scenario.final_evaluation, response: finalEvaluation, expected_audit_event: "user_interaction:final_evaluation_submitted" });

  const finalDetail = await api(`/api/tasks/${detail.task.id}`);
  const executedSubtasks = finalDetail.subtasks.filter((subtask) => subtask.stats?.execution_count > 0);
  const completedSubtasks = finalDetail.subtasks.filter((subtask) => subtask.status === "completed");
  result.final_task_status = finalDetail.task.status;
  result.final_subtask_statuses = finalDetail.subtasks.map((subtask) => ({ id: subtask.id, index: subtask.index, status: subtask.status, stats: subtask.stats }));
  result.skill_upgrade_count = finalDetail.skill_upgrades.length;
  result.skill_upgrades = finalDetail.skill_upgrades;
  result.feedback_count = finalDetail.feedback.length;
  result.execution_count = finalDetail.executions.length;

  if (executedSubtasks.length !== finalDetail.subtasks.length) throw new Error(`Expected every subtask to have execution records, got ${executedSubtasks.length}/${finalDetail.subtasks.length}`);
  if (completedSubtasks.length !== finalDetail.subtasks.length) throw new Error(`Expected every subtask to be completed, got ${completedSubtasks.length}/${finalDetail.subtasks.length}`);
  if (finalDetail.task.status !== "completed") throw new Error(`Expected task to be completed after final evaluation, got ${finalDetail.task.status}`);
  if (includeRepairCycle && !repairCycleUsed) throw new Error("Expected repair cycle to run, but it did not.");
  if (includeRepairCycle && !finalDetail.skill_upgrades.length) throw new Error("Expected at least one skill upgrade event from repair feedback.");

  addInteraction("complete_flow_verified", {
    task_id: finalDetail.task.id,
    final_task_status: finalDetail.task.status,
    execution_count: finalDetail.executions.length,
    feedback_count: finalDetail.feedback.length,
    skill_upgrade_count: finalDetail.skill_upgrades.length,
    skill_upgrade_modes: finalDetail.skill_upgrades.map((upgrade) => upgrade.mode),
  });
}

async function runSubtaskCycle({ detail, subtask, subtaskIndex, forceNoSkill, instruction, feedbackPayload, cycleLabel }) {
  if (!subtask) throw new Error(`No subtask available for cycle ${cycleLabel}`);
  const selectedSkill = forceNoSkill ? null : chooseSkill(subtask.candidate_skills || []);
  const skillId = forceNoSkill ? NO_SKILL_ID : selectedSkill?.id || subtask.candidate_skill_ids?.[0];
  if (!skillId) throw new Error(`No selectable skill found for subtask ${subtask.id}`);

  const run = {
    cycle_label: cycleLabel,
    subtask_index: subtaskIndex,
    subtask_id: subtask.id,
    subtask_goal: subtask.goal,
    force_no_skill: forceNoSkill,
    selected_skill_id: skillId,
    selected_skill_name: forceNoSkill ? "s=empty" : selectedSkill?.name || null,
  };
  addInteraction("skill_choice_prepared", { cycle_label: cycleLabel, subtask_id: subtask.id, subtask_goal: subtask.goal, selected_skill_id: skillId, selected_skill_name: run.selected_skill_name, selection_policy: scenario.skill_selection_policy });

  if (forceNoSkill) {
    addInteraction("skill_generation_bootstrap_requested", {
      cycle_label: cycleLabel,
      subtask_id: subtask.id,
      requested_skill_id: NO_SKILL_ID,
      note: "Execution intentionally starts with s=empty so trace capture can bootstrap a task skill.",
      expected_audit_events: ["execution_log:execution_completed with bootstrap_skill", "skill_file_change:task_skill_snapshot_written"],
    });
  } else {
    await api(`/api/subtasks/${subtask.id}/select-skill`, { method: "POST", body: JSON.stringify({ skill_id: skillId }) });
    addInteraction("skill_selected", { cycle_label: cycleLabel, subtask_id: subtask.id, skill_id: skillId, expected_audit_events: ["user_interaction:skill_selected", "skill_file_change:selected_skill_snapshot_written"] });
    await api(`/api/subtasks/${subtask.id}/skill-usage`, { method: "POST", body: JSON.stringify({ skill_id: skillId, must_use_first: true, instructions: instruction }) });
    addInteraction("skill_usage_updated", { cycle_label: cycleLabel, subtask_id: subtask.id, skill_id: skillId, user_input: instruction, expected_audit_event: "user_interaction:skill_usage_updated" });
  }

  const execution = await api(`/api/subtasks/${subtask.id}/execute`, { method: "POST", body: JSON.stringify({ skill_id: skillId }) });
  run.execution_id = execution.execution.id;
  addInteraction("execution_started", { cycle_label: cycleLabel, subtask_id: subtask.id, execution_id: execution.execution.id, expected_audit_events: ["user_interaction:execution_started_by_user", "execution_log:execution_started"] });

  detail = await waitForSubtask(detail.task.id, subtask.id, ["waiting_feedback"]);
  const executedSubtask = detail.subtasks.find((item) => item.id === subtask.id);
  run.status_after_execution = executedSubtask?.status || null;
  run.summary = executedSubtask?.summary || null;
  run.generated_or_selected_skill_id_after_execution = executedSubtask?.selected_skill_id || null;
  addInteraction("execution_completed", { cycle_label: cycleLabel, subtask_id: subtask.id, status: executedSubtask?.status, selected_skill_id_after_execution: executedSubtask?.selected_skill_id || null, summary: executedSubtask?.summary || null, expected_audit_events: ["execution_log:trace_recorded", "execution_log:execution_completed"] });

  const feedbackResponse = await api(`/api/subtasks/${subtask.id}/feedback`, { method: "POST", body: JSON.stringify(feedbackPayload) });
  run.feedback_id = feedbackResponse.feedback.id;
  run.feedback_accepted = Boolean(feedbackResponse.feedback.accepted);
  run.skill_update = feedbackResponse.skill_update || null;
  run.skill_upgrade = feedbackResponse.skill_upgrade || null;
  run.seed_promotion = feedbackResponse.seed_promotion || null;
  run.task_status_after_feedback = feedbackResponse.task?.status || null;
  addInteraction(run.feedback_accepted ? "positive_feedback_submitted" : "repair_feedback_submitted", {
    cycle_label: cycleLabel,
    subtask_id: subtask.id,
    feedback_id: feedbackResponse.feedback.id,
    user_input: feedbackPayload,
    accepted: feedbackResponse.feedback.accepted,
    skill_update_mode: feedbackResponse.skill_update?.mode || null,
    skill_upgrade_id: feedbackResponse.skill_upgrade?.id || null,
    next_task_status: feedbackResponse.task?.status || null,
    expected_audit_events: ["skill_evolution", "user_interaction:feedback_submitted"],
  });

  run.detail_after_feedback = await api(`/api/tasks/${detail.task.id}`);
  run.subtask_status_after_feedback = run.detail_after_feedback.subtasks.find((item) => item.id === subtask.id)?.status || null;
  return run;
}

async function api(route, options = {}) {
  let response;
  try {
    response = await fetch(`${apiBase}${route}`, { headers: { "Content-Type": "application/json" }, ...options });
  } catch (error) {
    throw new Error(`Cannot reach backend at ${apiBase}${route}. Start the Node backend with "cd server" then "npm run dev", or set API_BASE to the running backend URL. Original error: ${error.message}`);
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${route} failed ${response.status}: ${text}`);
  return data;
}

async function waitForSubtask(taskId, subtaskId, statuses) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await api(`/api/tasks/${taskId}`);
    const subtask = detail.subtasks.find((item) => item.id === subtaskId);
    if (subtask && statuses.includes(subtask.status)) return detail;
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for subtask ${subtaskId} to reach ${statuses.join(", ")}`);
}

async function waitForTaskStatus(taskId, statuses) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await api(`/api/tasks/${taskId}`);
    if (statuses.includes(detail.task.status)) return detail;
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for task ${taskId} to reach ${statuses.join(", ")}`);
}

function currentSubtask(detail) {
  const subtasks = detail.subtasks || [];
  const index = Math.min(detail.task?.current_subtask_index || 0, Math.max(0, subtasks.length - 1));
  return subtasks[index] || subtasks.find((subtask) => !["completed", "superseded", "terminated"].includes(subtask.status));
}

function chooseSkill(skills) {
  if (!skills.length) return null;
  const nonEmpty = skills.filter((skill) => !skill.is_no_skill && skill.id !== NO_SKILL_ID);
  const pool = nonEmpty.length ? nonEmpty : skills;
  const preferred = pool.find((skill) => {
    const text = `${skill.id} ${skill.name} ${skill.description || ""} ${(skill.tags || []).join(" ")}`.toLowerCase();
    return ["code", "implementation", "frontend", "html", "javascript", "structured", "output", "pomodoro"].some((word) => text.includes(word));
  });
  return preferred || pool[0];
}

function feedback(rating, comment, overrides = {}) {
  return {
    rating,
    reasons: [],
    comment,
    source: "pomodoro_validation_flow_complete_test",
    is_explicit: true,
    checkpoint_status: "ready",
    checkpoint_reasons: [],
    refinement_instructions: "",
    ...overrides,
  };
}

function addInteraction(action, payload = {}) {
  result.interactions.push({ action, timestamp: new Date().toISOString(), ...payload });
}

function writeResult(payload) {
  const dir = path.join(process.cwd(), "data", "test-runs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `pomodoro-validation-flow-${safeTimestamp(new Date())}.json`);
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return file;
}

function safeTimestamp(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function boolEnv(name, defaultValue) {
  const value = process.env[name];
  if (value == null || value === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

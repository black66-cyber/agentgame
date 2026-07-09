import fs from "node:fs";
import path from "node:path";

const NO_SKILL_ID = "__no_skill__";
const apiBase = (process.env.API_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");
const dryRun = boolEnv("POMODORO_ALL_UPGRADES_DRY_RUN", boolEnv("POMODORO_DRY_RUN", false));
const bootstrapFirstSkill = boolEnv("POMODORO_BOOTSTRAP_SKILL", true);
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS || 240000);
const pollMs = Number(process.env.TEST_POLL_MS || 1000);

const scenario = {
  name: "pomodoro_every_subtask_skill_upgrade_flow",
  description: "End-to-end Pomodoro validation flow that forces at least one skill upgrade on every subtask before accepting it.",
  task_input: "Build a Pomodoro-style time management web page. It must include a 25 minute focus timer, a 5 minute break timer, start/pause/reset controls, a task list, completion statistics, and a single-page HTML/CSS/JS implementation.",
  edited_plan_lines: [
    "Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.",
    "Design the single-page structure: timer display, mode label, controls, task input, task list, and daily statistics.",
    "Implement HTML, CSS, and JavaScript for timer state, button events, task completion, and persisted stats.",
    "Review whether the final page satisfies the original goal and return complete runnable single-page code.",
  ],
  subtask_instructions: [
    "Clarify concrete acceptance criteria for focus/break modes, controls, task completion, statistics, and persistence.",
    "Design an implementation-ready single-page layout and state model for the Pomodoro timer, task list, and stats.",
    "Produce complete runnable single-page HTML/CSS/JS with timer state, button handlers, tasks, stats, and localStorage persistence.",
    "Review the final result against the goal and return complete runnable code with any edge-case notes.",
  ],
  repair_feedback_by_subtask: [
    repairFeedback("The requirement clarification is still too generic. Upgrade the skill so it always lists concrete Pomodoro acceptance criteria: focus/break durations, timer state transitions, start/pause/reset behavior, task completion, stats, and persistence."),
    repairFeedback("The design output is still too plan-like. Upgrade the skill so it produces implementation-ready single-page structure, named DOM regions, state variables, and event responsibilities."),
    repairFeedback("The implementation output is incomplete. Upgrade the skill so it returns complete runnable HTML/CSS/JS and explicitly implements timer state, button events, task completion, statistics, and persistence."),
    repairFeedback("The review output is not strict enough. Upgrade the skill so final review verifies every original requirement and returns the complete runnable single-page code path instead of a summary only."),
  ],
  positive_feedback_by_subtask: [
    positiveFeedback("The upgraded clarification skill now captures concrete Pomodoro acceptance criteria and can be reused."),
    positiveFeedback("The upgraded design skill now produces implementation-ready structure and state responsibilities."),
    positiveFeedback("The upgraded implementation skill now focuses on complete runnable single-page HTML/CSS/JS."),
    positiveFeedback("The upgraded review skill now verifies the whole goal and preserves the complete runnable code path."),
  ],
  final_evaluation: {
    accepted: true,
    useful: "yes",
    goal_match: "yes",
    improve_next_time: "Keep visual polish, accessibility, and timer edge cases in future upgrades.",
    most_helpful: "Every subtask was deliberately repaired once, producing one skill upgrade per subtask before the task was completed.",
    unnecessary_or_wrong: "If an upgrade is unrelated to the subtask, tighten the repair feedback or recommendation scoring.",
  },
};

const result = {
  ok: false,
  mode: dryRun ? "dry_run" : "api_flow",
  started_at: new Date().toISOString(),
  api_base: apiBase,
  bootstrap_first_skill: bootstrapFirstSkill,
  scenario,
  interactions: [],
  subtask_runs: [],
};

try {
  if (dryRun) {
    addInteraction("dry_run_created", { note: "No backend calls were made. The scenario documents a forced-upgrade pass for every subtask." });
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
    upgraded_subtask_count: result.upgraded_subtask_count ?? null,
    skill_upgrade_count: result.skill_upgrade_count ?? null,
    error: result.error?.message || null,
  }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

async function runApiFlow() {
  const status = await api("/api/llm/status");
  addInteraction("status_checked", { response: status });

  let detail = await api("/api/tasks", { method: "POST", body: JSON.stringify({ question: scenario.task_input }) });
  result.task_id = detail.task.id;
  addInteraction("task_created", { task_id: detail.task.id, subtask_count: detail.subtasks.length, user_input: scenario.task_input });

  const planText = scenario.edited_plan_lines.join("\n");
  detail = await api(`/api/tasks/${detail.task.id}/plan`, { method: "POST", body: JSON.stringify({ plan_text: planText }) });
  addInteraction("plan_edited", { task_id: detail.task.id, subtask_ids: detail.subtasks.map((subtask) => subtask.id), user_input: planText });

  const upgradeBySubtask = new Map();
  for (let index = 0; index < detail.subtasks.length; index += 1) {
    detail = await api(`/api/tasks/${detail.task.id}`);
    const subtask = detail.subtasks[index];
    if (!subtask) throw new Error(`Missing subtask at index ${index}`);

    const repairRun = await runSubtaskCycle({
      detail,
      subtask,
      subtaskIndex: index,
      forceNoSkill: bootstrapFirstSkill && index === 0,
      instruction: scenario.subtask_instructions[index],
      feedbackPayload: scenario.repair_feedback_by_subtask[index],
      cycleLabel: "upgrade_probe",
    });
    result.subtask_runs.push(repairRun);
    detail = repairRun.detail_after_feedback;

    if (repairRun.feedback_accepted !== false) throw new Error(`Expected repair feedback to keep subtask ${subtask.id} active.`);
    if (!repairRun.skill_upgrade?.id) throw new Error(`Expected a skill upgrade for subtask ${subtask.id}, but none was returned.`);
    upgradeBySubtask.set(subtask.id, repairRun.skill_upgrade.id);

    const acceptedRun = await runSubtaskCycle({
      detail,
      subtask: currentSubtask(detail),
      subtaskIndex: index,
      forceNoSkill: false,
      instruction: `${scenario.subtask_instructions[index]} Use the upgraded skill and produce the corrected output now.`,
      feedbackPayload: scenario.positive_feedback_by_subtask[index],
      cycleLabel: "upgrade_acceptance_rerun",
    });
    result.subtask_runs.push(acceptedRun);
    detail = acceptedRun.detail_after_feedback;

    if (acceptedRun.feedback_accepted !== true) throw new Error(`Expected accepted rerun for subtask ${subtask.id}.`);
  }

  detail = await waitForTaskStatus(detail.task.id, ["awaiting_final_evaluation"]);
  addInteraction("all_subtasks_completed", {
    task_id: detail.task.id,
    task_status: detail.task.status,
    upgrade_by_subtask: Object.fromEntries(upgradeBySubtask),
    subtask_statuses: detail.subtasks.map((subtask) => ({ id: subtask.id, index: subtask.index, status: subtask.status })),
  });

  const finalEvaluation = await api(`/api/tasks/${detail.task.id}/final-evaluation`, { method: "POST", body: JSON.stringify(scenario.final_evaluation) });
  addInteraction("final_evaluation_submitted", { task_id: detail.task.id, user_input: scenario.final_evaluation, response: finalEvaluation });

  const finalDetail = await api(`/api/tasks/${detail.task.id}`);
  const completedSubtasks = finalDetail.subtasks.filter((subtask) => subtask.status === "completed");
  const upgradedSubtaskIds = new Set(finalDetail.skill_upgrades.map((upgrade) => upgrade.subtask_id));
  result.final_task_status = finalDetail.task.status;
  result.final_subtask_statuses = finalDetail.subtasks.map((subtask) => ({ id: subtask.id, index: subtask.index, status: subtask.status, stats: subtask.stats }));
  result.skill_upgrade_count = finalDetail.skill_upgrades.length;
  result.upgraded_subtask_count = upgradedSubtaskIds.size;
  result.skill_upgrades = finalDetail.skill_upgrades;
  result.feedback_count = finalDetail.feedback.length;
  result.execution_count = finalDetail.executions.length;
  result.upgrade_by_subtask = Object.fromEntries(upgradeBySubtask);

  if (completedSubtasks.length !== finalDetail.subtasks.length) throw new Error(`Expected every subtask completed, got ${completedSubtasks.length}/${finalDetail.subtasks.length}.`);
  if (finalDetail.task.status !== "completed") throw new Error(`Expected completed task after final evaluation, got ${finalDetail.task.status}.`);
  for (const subtask of finalDetail.subtasks) {
    if (!upgradedSubtaskIds.has(subtask.id)) throw new Error(`Expected at least one skill upgrade for subtask ${subtask.id}.`);
  }

  addInteraction("every_subtask_upgrade_verified", {
    task_id: finalDetail.task.id,
    final_task_status: finalDetail.task.status,
    execution_count: finalDetail.executions.length,
    feedback_count: finalDetail.feedback.length,
    skill_upgrade_count: finalDetail.skill_upgrades.length,
    upgraded_subtask_count: upgradedSubtaskIds.size,
    skill_upgrade_modes: finalDetail.skill_upgrades.map((upgrade) => upgrade.mode),
    upgrade_by_subtask: Object.fromEntries(upgradeBySubtask),
  });
}

async function runSubtaskCycle({ detail, subtask, subtaskIndex, forceNoSkill, instruction, feedbackPayload, cycleLabel }) {
  if (!subtask) throw new Error(`No subtask available for ${cycleLabel}.`);
  const selectedSkill = forceNoSkill ? null : chooseSkill(subtask.candidate_skills || []);
  const skillId = forceNoSkill ? NO_SKILL_ID : selectedSkill?.id || subtask.candidate_skill_ids?.[0];
  if (!skillId) throw new Error(`No selectable skill found for subtask ${subtask.id}.`);

  const run = {
    cycle_label: cycleLabel,
    subtask_index: subtaskIndex,
    subtask_id: subtask.id,
    subtask_goal: subtask.goal,
    force_no_skill: forceNoSkill,
    selected_skill_id: skillId,
    selected_skill_name: forceNoSkill ? "s=empty" : selectedSkill?.name || null,
  };
  addInteraction("skill_choice_prepared", { ...run });

  if (forceNoSkill) {
    addInteraction("skill_generation_bootstrap_requested", {
      cycle_label: cycleLabel,
      subtask_id: subtask.id,
      requested_skill_id: NO_SKILL_ID,
      note: "Start with s=empty so execution creates a bootstrap task skill before repair feedback upgrades it.",
    });
  } else {
    await api(`/api/subtasks/${subtask.id}/select-skill`, { method: "POST", body: JSON.stringify({ skill_id: skillId }) });
    await api(`/api/subtasks/${subtask.id}/skill-usage`, { method: "POST", body: JSON.stringify({ skill_id: skillId, must_use_first: true, instructions: instruction }) });
    addInteraction("skill_selected_and_usage_updated", { cycle_label: cycleLabel, subtask_id: subtask.id, skill_id: skillId, instructions: instruction });
  }

  const execution = await api(`/api/subtasks/${subtask.id}/execute`, { method: "POST", body: JSON.stringify({ skill_id: skillId }) });
  run.execution_id = execution.execution.id;
  addInteraction("execution_started", { cycle_label: cycleLabel, subtask_id: subtask.id, execution_id: execution.execution.id });

  detail = await waitForSubtask(detail.task.id, subtask.id, ["waiting_feedback"]);
  const executedSubtask = detail.subtasks.find((item) => item.id === subtask.id);
  run.status_after_execution = executedSubtask?.status || null;
  run.generated_or_selected_skill_id_after_execution = executedSubtask?.selected_skill_id || null;
  run.summary = executedSubtask?.summary || null;
  addInteraction("execution_completed", { cycle_label: cycleLabel, subtask_id: subtask.id, status: executedSubtask?.status, selected_skill_id_after_execution: executedSubtask?.selected_skill_id || null });

  const feedbackResponse = await api(`/api/subtasks/${subtask.id}/feedback`, { method: "POST", body: JSON.stringify(feedbackPayload) });
  run.feedback_id = feedbackResponse.feedback.id;
  run.feedback_accepted = Boolean(feedbackResponse.feedback.accepted);
  run.skill_update = feedbackResponse.skill_update || null;
  run.skill_upgrade = feedbackResponse.skill_upgrade || null;
  run.task_status_after_feedback = feedbackResponse.task?.status || null;
  addInteraction(run.feedback_accepted ? "positive_feedback_submitted" : "repair_feedback_submitted", {
    cycle_label: cycleLabel,
    subtask_id: subtask.id,
    feedback_id: feedbackResponse.feedback.id,
    accepted: feedbackResponse.feedback.accepted,
    skill_update_mode: feedbackResponse.skill_update?.mode || null,
    skill_upgrade_id: feedbackResponse.skill_upgrade?.id || null,
    user_input: feedbackPayload,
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
  throw new Error(`Timed out waiting for subtask ${subtaskId} to reach ${statuses.join(", ")}.`);
}

async function waitForTaskStatus(taskId, statuses) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await api(`/api/tasks/${taskId}`);
    if (statuses.includes(detail.task.status)) return detail;
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for task ${taskId} to reach ${statuses.join(", ")}.`);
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

function repairFeedback(comment) {
  return {
    rating: "bad",
    reasons: ["Incomplete content"],
    comment,
    source: "pomodoro_every_subtask_skill_upgrade_flow",
    is_explicit: true,
    checkpoint_status: "not_ready",
    checkpoint_reasons: ["Incomplete content"],
    refinement_instructions: "Upgrade the selected skill with this feedback, then rerun the same subtask before moving on.",
  };
}

function positiveFeedback(comment) {
  return {
    rating: "good",
    reasons: [],
    comment,
    source: "pomodoro_every_subtask_skill_upgrade_flow",
    is_explicit: true,
    checkpoint_status: "ready",
    checkpoint_reasons: [],
    refinement_instructions: "",
  };
}

function addInteraction(action, payload = {}) {
  result.interactions.push({ action, timestamp: new Date().toISOString(), ...payload });
}

function writeResult(payload) {
  const dir = path.join(process.cwd(), "data", "test-runs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `pomodoro-every-subtask-upgrade-flow-${safeTimestamp(new Date())}.json`);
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

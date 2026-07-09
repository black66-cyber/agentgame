import fs from "node:fs";
import path from "node:path";

const apiBase = (process.env.API_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");
const allowFallback = boolEnv("ALLOW_FALLBACK", false);
const allowLlmProxy = boolEnv("ALLOW_LLM_PROXY", false);
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS || 240000);
const pollMs = Number(process.env.TEST_POLL_MS || 1000);

const question = process.env.TEST_TASK || "Build a Pomodoro-style time management web page with a 25 minute focus timer, a 5 minute break timer, start/pause/reset controls, a task list, completion stats, and a single-page HTML/CSS/JS implementation.";
const plan = [
  "Clarify Pomodoro web page requirements and interaction states: focus timer, break timer, start, pause, reset, task list, stats.",
  "Design the single-page structure: timer display, mode label, controls, task input, task list, and daily statistics.",
  "Implement HTML, CSS, and JavaScript for timer state, button events, task completion, and persisted stats.",
  "Review whether the final page satisfies the original goal and return complete runnable single-page code.",
].join("\n");

const startedAt = new Date();
const result = {
  started_at: startedAt.toISOString(),
  api_base: apiBase,
  allow_fallback: allowFallback,
  allow_llm_proxy: allowLlmProxy,
  question,
  ok: false,
  steps: [],
};

try {
  const status = await api("/api/llm/status");
  result.status = status;
  result.steps.push({ step: "status", status });
  assertRealExecutorConfigured(status);

  let detail = await api("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ question }),
  });
  result.task_id = detail.task.id;
  result.steps.push({ step: "task_created", task_id: detail.task.id, subtask_count: detail.subtasks.length });

  detail = await api(`/api/tasks/${detail.task.id}/plan`, {
    method: "POST",
    body: JSON.stringify({ plan_text: plan }),
  });
  result.steps.push({ step: "plan_edited", subtask_count: detail.subtasks.length });

  const subtask = detail.subtasks[0];
  const selectedSkill = chooseSkill(subtask.candidate_skills || []);
  result.subtask_id = subtask.id;
  result.skill_id = selectedSkill?.id || subtask.candidate_skill_ids?.[0] || null;
  result.steps.push({ step: "skill_chosen", subtask_id: subtask.id, skill_id: result.skill_id, skill_name: selectedSkill?.name || null });

  await api(`/api/subtasks/${subtask.id}/select-skill`, {
    method: "POST",
    body: JSON.stringify({ skill_id: result.skill_id }),
  });

  await api(`/api/subtasks/${subtask.id}/skill-usage`, {
    method: "POST",
    body: JSON.stringify({
      skill_id: result.skill_id,
      must_use_first: true,
      instructions: "Use the selected skill to produce runnable single-page HTML/CSS/JS. Cover timer state, controls, task list, completion stats, and persistence.",
    }),
  });
  result.steps.push({ step: "skill_usage_updated" });

  const executionResponse = await api(`/api/subtasks/${subtask.id}/execute`, {
    method: "POST",
    body: JSON.stringify({ skill_id: result.skill_id }),
  });
  result.execution_id = executionResponse.execution.id;
  result.steps.push({ step: "execution_started", execution_id: result.execution_id });

  detail = await waitForSubtask(detail.task.id, subtask.id, ["waiting_feedback", "completed"]);
  const executedSubtask = detail.subtasks.find((item) => item.id === subtask.id);
  result.execution_summary = executedSubtask?.summary || null;
  result.steps.push({
    step: "execution_completed",
    status: executedSubtask?.status,
    openclaw_used: Boolean(executedSubtask?.summary?.openclaw_used),
    openclaw_mode: executedSubtask?.summary?.openclaw_mode || null,
    llm_used: Boolean(executedSubtask?.summary?.llm_used),
  });
  assertRealExecutionUsed(executedSubtask);

  const feedback = await api(`/api/subtasks/${subtask.id}/feedback`, {
    method: "POST",
    body: JSON.stringify({
      rating: "good",
      reasons: [],
      comment: "Automated real-service smoke test accepted this subtask output.",
      source: "automated_openclaw_flow_test",
      is_explicit: true,
      checkpoint_status: "ready",
      checkpoint_reasons: [],
      refinement_instructions: "",
    }),
  });
  result.feedback_id = feedback.feedback.id;
  result.skill_update_mode = feedback.skill_update?.mode || null;
  result.steps.push({ step: "feedback_submitted", feedback_id: result.feedback_id, skill_update_mode: result.skill_update_mode });

  result.ok = true;
} catch (error) {
  result.ok = false;
  result.error = {
    name: error.name,
    message: error.message,
    stack: error.stack,
  };
} finally {
  result.ended_at = new Date().toISOString();
  result.duration_ms = Date.parse(result.ended_at) - Date.parse(result.started_at);
  const outputPath = writeResult(result);
  console.log(JSON.stringify({ ok: result.ok, output_path: outputPath, task_id: result.task_id || null, error: result.error?.message || null }, null, 2));
  if (!result.ok) process.exitCode = 1;
}

async function api(route, options = {}) {
  const response = await fetch(`${apiBase}${route}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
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

function chooseSkill(skills) {
  if (!skills.length) return null;
  const preferred = skills.find((skill) => {
    const text = `${skill.id} ${skill.name} ${(skill.tags || []).join(" ")}`.toLowerCase();
    return text.includes("code") || text.includes("implementation") || text.includes("frontend") || text.includes("代码") || text.includes("实现");
  });
  return preferred || skills.find((skill) => !skill.is_no_skill) || skills[0];
}

function assertRealExecutorConfigured(status) {
  const openclaw = status.openclaw || {};
  const hasExecutor = Boolean(openclaw.execute_url);
  const hasCli = Boolean(openclaw.cli_enabled);
  const hasLlmProxy = Boolean(status.enabled && status.base_url);
  if (allowFallback) return;
  if (hasExecutor || hasCli) return;
  if (allowLlmProxy && hasLlmProxy) return;
  throw new Error("No real OpenClaw executor is configured. Set OPENCLAW_EXECUTE_URL or OPENCLAW_CLI_ENABLED=true, or run with ALLOW_LLM_PROXY=true / ALLOW_FALLBACK=true.");
}

function assertRealExecutionUsed(subtask) {
  const summary = subtask?.summary || {};
  if (allowFallback) return;
  if (summary.openclaw_used) return;
  if (allowLlmProxy && summary.llm_used) return;
  throw new Error(`Execution used fallback instead of real OpenClaw. mode=${summary.openclaw_mode || "unknown"}, llm_used=${Boolean(summary.llm_used)}`);
}

function writeResult(payload) {
  const dir = path.join(process.cwd(), "data", "test-runs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `openclaw-flow-${safeTimestamp(new Date())}.json`);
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

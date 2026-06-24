const state = {
  taskId: null,
  taskDetail: null,
  currentSubtask: null,
  selectedSkillId: null,
  selectedRating: null,
  checkpointStatus: "ready",
  lastUpgradeTags: [],
  latestUpgrade: null,
  skillLibrary: null,
  skillLibraryCategory: "your_skill",
  selectedLibrarySkillId: null,
  auto: {
    mode: "idle",
    remaining: 0,
    paused: false,
    timerId: null,
    callback: null,
  },
};

const apiBaseFromUrl = new URLSearchParams(window.location.search).get("api");
if (apiBaseFromUrl) localStorage.setItem("openclaw_api_base", apiBaseFromUrl);
const API_BASE = apiBaseFromUrl || localStorage.getItem("openclaw_api_base") || (window.location.protocol === "file:" ? "http://127.0.0.1:8787" : "");
const AUTO_SKILL_SECONDS = 6;
const AUTO_FEEDBACK_SECONDS = 10;

const checkpointReasonOptions = [
  "Does not match the subtask goal",
  "Incomplete content",
];

const badReasonOptions = [
  "Goal Mismatch",
  "Wrong Content",
  "Style Mismatch",
  "Poor Structure",
  "Too Complex",
  "Too Simple",
  "Wrong Format",
  "Missing Key Points",
  "Tool Misuse",
  "Other",
];

const $ = (id) => document.getElementById(id);

window.addEventListener("DOMContentLoaded", () => {
  $("submitTaskBtn").addEventListener("click", submitTask);
  $("executeBtn").addEventListener("click", executeCurrentSubtask);
  $("submitFeedbackBtn").addEventListener("click", submitFeedback);
  $("submitFinalBtn").addEventListener("click", submitFinalEvaluation);
  $("pauseAutoBtn").addEventListener("click", toggleAutoPause);
  $("continueNowBtn").addEventListener("click", continueNow);
  $("editPlanBtn").addEventListener("click", openPlanEditor);
  $("savePlanBtn").addEventListener("click", savePlanRevision);
  $("cancelPlanBtn").addEventListener("click", closePlanEditor);
  $("saveSkillUsageBtn").addEventListener("click", saveSkillUsage);
  document.querySelectorAll("[data-rating]").forEach((button) => {
    button.addEventListener("click", () => selectRating(button.dataset.rating));
  });
  document.querySelectorAll("[data-checkpoint]").forEach((button) => {
    button.addEventListener("click", () => selectCheckpoint(button.dataset.checkpoint));
  });
  document.querySelectorAll("[data-library-tab]").forEach((button) => {
    button.addEventListener("click", () => selectLibraryCategory(button.dataset.libraryTab));
  });
  renderBadReasons();
  renderCheckpointReasons();
  loadSkillLibrary();
});

async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.message || data.error || "Request failed");
  }
  return data;
}

async function submitTask() {
  const question = $("questionInput").value.trim();
  if (!question) return;
  $("submitTaskBtn").disabled = true;
  try {
    const detail = await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ question }),
    });
    state.taskId = detail.task.id;
    state.taskDetail = detail;
    state.lastUpgradeTags = [];
    state.latestUpgrade = null;
    clearAutoWindow();
    $("unityUrl").textContent = `/api/unity/state/${state.taskId}`;
    renderTask();
    await loadSkillLibrary();
  } catch (error) {
    showError(error);
  } finally {
    $("submitTaskBtn").disabled = false;
  }
}

function renderTask() {
  const detail = state.taskDetail;
  if (!detail) return;
  clearAutoWindow();
  $("taskStatus").textContent = detail.task.status;
  $("editPlanBtn").disabled = !state.taskId;
  const subtasks = detail.subtasks;
  const currentIndex = detail.task.current_subtask_index || 0;
  state.currentSubtask = subtasks[currentIndex] || subtasks[subtasks.length - 1];
  $("progressText").textContent = `${Math.min(currentIndex + 1, subtasks.length)} / ${subtasks.length}`;
  renderSubtasks(subtasks, currentIndex);
  renderCurrentSubtask();
}

function renderSubtasks(subtasks, currentIndex) {
  $("subtaskList").innerHTML = subtasks
    .map((subtask, index) => {
      const active = index === currentIndex ? "active" : "";
      const done = subtask.status === "completed" ? "done" : "";
      return `<article class="subtask-card ${active} ${done}">
        <div class="subtask-index">Subtask ${subtask.index} · ${subtask.status}</div>
        <p>${escapeHtml(subtask.goal)}</p>
      </article>`;
    })
    .join("");
}

function renderCurrentSubtask() {
  const subtask = state.currentSubtask;
  $("traceList").innerHTML = "";
  renderUpgrade(state.lastUpgradeTags);
  $("summaryPanel").classList.add("hidden");
  $("finalPanel").classList.add("hidden");
  state.selectedRating = null;
  state.checkpointStatus = "ready";
  $("submitFeedbackBtn").disabled = true;
  renderCheckpointSelection();
  if (!subtask) {
    $("currentSubtaskTitle").textContent = "等待任务";
    $("skillCards").innerHTML = "";
    $("executeBtn").disabled = true;
    return;
  }
  $("currentSubtaskTitle").textContent = `Subtask ${subtask.index}: ${subtask.goal}`;
  state.selectedSkillId = subtask.selected_skill_id || subtask.candidate_skill_ids?.[0] || null;
  renderSkillCards(subtask.candidate_skills || []);
  renderSkillUsagePolicy(subtask);
  $("executeBtn").disabled = !state.selectedSkillId || ["running", "waiting_feedback", "completed"].includes(subtask.status);

  if (subtask.status === "waiting_feedback" || subtask.status === "completed") {
    renderSummary(subtask);
  }
  if (state.taskDetail.task.status === "awaiting_final_evaluation" || state.taskDetail.task.status === "completed") {
    $("finalPanel").classList.remove("hidden");
    $("finalResult").textContent = state.taskDetail.task.final_result || collectFinalResult(state.taskDetail.subtasks || []);
    clearAutoWindow();
    $("taskStatus").textContent = "等待最终反馈";
    return;
  }
  if (subtask.status === "skill_selection" && state.selectedSkillId) {
    startSkillSelectionWindow();
  }
  if (subtask.status === "waiting_feedback") {
    startFeedbackWindow();
  }
}

function renderSkillCards(skills) {
  $("skillCards").innerHTML = skills
    .map((skill) => {
      const selected = skill.id === state.selectedSkillId ? "selected" : "";
      const tags = (skill.tags || []).slice(0, 4).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
      const value = skill.skill_value || {};
      return `<article class="skill-card ${selected}" data-skill-id="${skill.id}">
        <div class="skill-id">${skill.id} · score ${skill.recommendation_score ?? "-"}</div>
        <h4>${escapeHtml(skill.name)}</h4>
        <p>${escapeHtml(skill.recommendation_reason || skill.description || "")}</p>
        <div class="mini-value">
          <strong>Φ=${escapeHtml(value.phi ?? "-")}</strong>
          <span>M=${escapeHtml(value.M ?? "-")} · E=${escapeHtml(value.E ?? "-")} · C=${escapeHtml(value.C ?? "-")}</span>
        </div>
        <div class="tags">${tags}</div>
        <button class="use-first-btn" data-use-first="${skill.id}">必须先用</button>
      </article>`;
    })
    .join("");
  document.querySelectorAll("[data-skill-id]").forEach((card) => {
    card.addEventListener("click", () => selectSkill(card.dataset.skillId));
  });
  document.querySelectorAll("[data-use-first]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      selectSkill(button.dataset.useFirst);
      $("skillUsageInstructions").focus();
    });
  });
}

async function selectSkill(skillId) {
  state.selectedSkillId = skillId;
  renderSkillCards(state.currentSubtask.candidate_skills || []);
  await api(`/api/subtasks/${state.currentSubtask.id}/select-skill`, {
    method: "POST",
    body: JSON.stringify({ skill_id: skillId }),
  });
  $("executeBtn").disabled = false;
  $("saveSkillUsageBtn").disabled = false;
}

async function executeCurrentSubtask() {
  const subtask = state.currentSubtask;
  if (!subtask || !state.selectedSkillId) return;
  clearAutoWindow();
  $("executeBtn").disabled = true;
  $("traceList").innerHTML = "";
  $("summaryPanel").classList.add("hidden");
  setCharacterState("thinking_to_selecting");
  const result = await api(`/api/subtasks/${subtask.id}/execute`, {
      method: "POST",
      body: JSON.stringify({ skill_id: state.selectedSkillId }),
    }).catch((error) => {
      showError(error);
      $("executeBtn").disabled = false;
      return null;
    });
  if (result) streamExecution(result.execution.id);
}

function streamExecution(executionId) {
  const source = new EventSource(`${API_BASE}/api/executions/${executionId}/stream`);
  source.addEventListener("trace", (event) => {
    const trace = JSON.parse(event.data);
    appendTrace(trace);
    setCharacterState(trace.character_state);
  });
  source.addEventListener("execution_complete", async () => {
    source.close();
    setCharacterState("reviewing_to_done");
    state.taskDetail = await api(`/api/tasks/${state.taskId}`);
    state.currentSubtask = state.taskDetail.subtasks.find((item) => item.id === state.currentSubtask.id);
    renderSubtasks(state.taskDetail.subtasks, state.taskDetail.task.current_subtask_index || 0);
    renderSummary(state.currentSubtask);
    startFeedbackWindow();
  });
  source.onerror = () => {
    source.close();
    setCharacterState("idle");
    $("taskStatus").textContent = "执行流连接失败";
  };
}

function appendTrace(trace) {
  const node = document.createElement("article");
  node.className = "trace-card";
  node.innerHTML = `<div class="trace-step">Round ${trace.step_index} · ${escapeHtml(trace.character_state)}</div>
    <strong>Thinking Summary</strong>
    <p>${escapeHtml(trace.thinking_summary)}</p>
    <strong>Action</strong>
    <p>${escapeHtml(trace.action)}</p>`;
  $("traceList").appendChild(node);
}

function renderSummary(subtask) {
  $("summaryPanel").classList.remove("hidden");
  const summary = subtask.summary || {};
  const userAnswer = summary.user_answer || subtask.user_answer || subtask.result || "";
  const traceSummary = Array.isArray(summary.execution_trace_summary)
    ? summary.execution_trace_summary.join("\n")
    : "";
  $("summaryList").innerHTML = `
    <dt>Subtask Goal</dt><dd>${escapeHtml(summary.subtask_goal || subtask.goal)}</dd>
    <dt>Used skill</dt><dd>${escapeHtml(summary.used_skill || subtask.selected_skill_id || "")}</dd>
    <dt>User Answer</dt><dd class="user-answer">${escapeHtml(userAnswer)}</dd>
    <dt>Execution Trace Summary</dt><dd class="trace-summary">${escapeHtml(traceSummary)}</dd>
    <dt>System Errors and Repairs</dt><dd>${escapeHtml((summary.system_errors_and_repairs || []).join("\n") || "无")}</dd>
  `;
}

function selectRating(rating) {
  pauseAutoWindow();
  state.selectedRating = rating;
  document.querySelectorAll("[data-rating]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.rating === rating);
  });
  $("badReasons").classList.toggle("hidden", rating !== "bad");
  $("submitFeedbackBtn").disabled = false;
}

function selectCheckpoint(status) {
  pauseAutoWindow();
  state.checkpointStatus = status;
  renderCheckpointSelection();
  if (status !== "ready") {
    state.selectedRating = "bad";
    document.querySelectorAll("[data-rating]").forEach((button) => {
      button.classList.toggle("selected", button.dataset.rating === "bad");
    });
    $("submitFeedbackBtn").disabled = false;
  } else {
    state.selectedRating = state.selectedRating && state.selectedRating !== "bad" ? state.selectedRating : "normal";
    document.querySelectorAll("[data-rating]").forEach((button) => {
      button.classList.toggle("selected", button.dataset.rating === state.selectedRating);
    });
    $("submitFeedbackBtn").disabled = false;
  }
}

function renderBadReasons() {
  $("badReasons").innerHTML = badReasonOptions
    .map((reason) => `<label><input type="checkbox" value="${reason}" />${reason}</label>`)
    .join("");
}

function renderCheckpointReasons() {
  $("checkpointReasons").innerHTML = checkpointReasonOptions
    .map((reason) => `<label><input type="checkbox" value="${reason}" />${reason}</label>`)
    .join("");
}

function renderCheckpointSelection() {
  document.querySelectorAll("[data-checkpoint]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.checkpoint === state.checkpointStatus);
  });
  const isReady = state.checkpointStatus === "ready";
  $("checkpointReasons").classList.toggle("hidden", isReady);
  $("refinementInstructions").classList.toggle("hidden", isReady);
}

async function submitFeedback() {
  if (!state.currentSubtask) return;
  clearAutoWindow();
  const checkpointReasons = Array.from($("checkpointReasons").querySelectorAll("input:checked")).map((item) => item.value);
  const rating = state.checkpointStatus === "ready" ? state.selectedRating : "bad";
  if (!rating) return;
  const reasons = Array.from($("badReasons").querySelectorAll("input:checked")).map((item) => item.value);
  const payload = {
    rating,
    reasons,
    comment: $("feedbackComment").value.trim(),
    source: "user",
    is_explicit: true,
    checkpoint_status: state.checkpointStatus,
    checkpoint_reasons: checkpointReasons,
    refinement_instructions: $("refinementInstructions").value.trim(),
  };
  const result = await api(`/api/subtasks/${state.currentSubtask.id}/feedback`, {
    method: "POST",
    body: JSON.stringify(payload),
  }).catch((error) => {
    showError(error);
    return null;
  });
  if (!result) return;
  state.lastUpgradeTags = result.skill_update?.enhancement_tags || [];
  state.latestUpgrade = result.skill_upgrade || null;
  state.taskDetail = await api(`/api/tasks/${state.taskId}`);
  $("feedbackComment").value = "";
  $("refinementInstructions").value = "";
  renderUpgradeDetail(state.latestUpgrade);
  renderTask();
  await loadSkillLibrary();
}

function renderUpgrade(tags) {
  $("upgradeTags").innerHTML = tags.map((tag) => `<li>${escapeHtml(tag)}</li>`).join("");
  renderUpgradeDetail(state.latestUpgrade);
}

function renderUpgradeDetail(upgrade) {
  if (!upgrade) {
    $("upgradeDetail").innerHTML = "";
    return;
  }
  const sourceFeedback = upgrade.source_feedback || {};
  $("upgradeDetail").innerHTML = `<article>
    <strong>升级前</strong>
    <p>${escapeHtml(upgrade.before_summary || "无")}</p>
    <strong>升级后</strong>
    <p>${escapeHtml(upgrade.after_summary || "无")}</p>
    <strong>为什么升级</strong>
    <p>${escapeHtml(upgrade.reason || "来自用户反馈或 trace 蒸馏")}</p>
    <strong>来自哪条 feedback</strong>
    <p>${escapeHtml(upgrade.feedback_id)} · ${escapeHtml(sourceFeedback.rating || "")} · ${escapeHtml((sourceFeedback.reasons || sourceFeedback.checkpoint_reasons || []).join(", "))}</p>
  </article>`;
}

async function submitFinalEvaluation() {
  const result = await api(`/api/tasks/${state.taskId}/final-evaluation`, {
    method: "POST",
    body: JSON.stringify({
      useful: $("finalUseful").value,
      goal_match: $("finalGoalMatch").value,
      improve_next_time: $("finalImprove").value,
      most_helpful: $("finalHelpful").value,
      unnecessary_or_wrong: $("finalWrong").value,
    }),
  }).catch((error) => {
    showError(error);
    return null;
  });
  if (!result) return;
  $("globalReview").textContent = JSON.stringify(result.global_review, null, 2);
  $("taskStatus").textContent = result.task.status;
}

function startSkillSelectionWindow() {
  scheduleAutoWindow({
    mode: "skill",
    seconds: AUTO_SKILL_SECONDS,
    title: "Skill 选择窗口",
    hint: "可选择任意 skill；不操作将使用 Top-1 自动执行。",
    actionText: "后自动执行",
    callback: () => executeCurrentSubtask(),
  });
}

function openPlanEditor() {
  if (!state.taskDetail) return;
  pauseAutoWindow();
  const latestRevision = (state.taskDetail.plan_revisions || []).at(-1);
  const planText = latestRevision?.plan_text || (state.taskDetail.subtasks || [])
    .map((subtask) => `${subtask.index}. ${subtask.goal}`)
    .join("\n");
  $("planEditorInput").value = planText;
  $("planEditorPanel").classList.remove("hidden");
}

function closePlanEditor() {
  $("planEditorPanel").classList.add("hidden");
}

async function savePlanRevision() {
  if (!state.taskId) return;
  clearAutoWindow();
  const result = await api(`/api/tasks/${state.taskId}/plan`, {
    method: "POST",
    body: JSON.stringify({ plan_text: $("planEditorInput").value }),
  }).catch((error) => {
    showError(error);
    return null;
  });
  if (!result) return;
  state.taskDetail = result;
  state.lastUpgradeTags = [];
  state.latestUpgrade = null;
  closePlanEditor();
  renderTask();
  await loadSkillLibrary();
}

function renderSkillUsagePolicy(subtask) {
  $("skillUsagePanel").classList.toggle("hidden", !subtask);
  $("saveSkillUsageBtn").disabled = !state.selectedSkillId;
  const policy = subtask?.skill_usage_policy || {};
  $("skillUsageInstructions").value = policy.instructions || "";
}

async function saveSkillUsage() {
  if (!state.currentSubtask || !state.selectedSkillId) return;
  pauseAutoWindow();
  const result = await api(`/api/subtasks/${state.currentSubtask.id}/skill-usage`, {
    method: "POST",
    body: JSON.stringify({
      skill_id: state.selectedSkillId,
      must_use_first: true,
      instructions: $("skillUsageInstructions").value.trim(),
    }),
  }).catch((error) => {
    showError(error);
    return null;
  });
  if (!result) return;
  state.currentSubtask = { ...state.currentSubtask, ...result.subtask };
  $("taskStatus").textContent = "已设置 skill 必须先用";
}

function startFeedbackWindow() {
  if (!state.currentSubtask || state.currentSubtask.status !== "waiting_feedback") return;
  scheduleAutoWindow({
    mode: "feedback",
    seconds: AUTO_FEEDBACK_SECONDS,
    title: "Subtask 反馈窗口",
    hint: "可评价本步结果；不操作将按 Normal 自动继续下一个子任务。",
    actionText: "后默认继续",
    callback: () => submitDefaultFeedback(),
  });
}

function scheduleAutoWindow({ mode, seconds, title, hint, actionText, callback }) {
  clearAutoWindow();
  state.auto.mode = mode;
  state.auto.remaining = seconds;
  state.auto.paused = false;
  state.auto.callback = callback;
  $("interactionTitle").textContent = title;
  $("interactionHint").textContent = hint;
  $("pauseAutoBtn").textContent = "暂停";
  $("continueNowBtn").textContent = "立即继续";
  $("interactionPanel").classList.remove("hidden");
  updateAutoCountdown(actionText);
  state.auto.timerId = window.setInterval(() => {
    if (state.auto.paused) return;
    state.auto.remaining -= 1;
    updateAutoCountdown(actionText);
    if (state.auto.remaining <= 0) {
      const next = state.auto.callback;
      clearAutoWindow();
      if (next) next();
    }
  }, 1000);
}

function updateAutoCountdown(actionText = "后继续") {
  $("interactionCountdown").textContent = `${Math.max(state.auto.remaining, 0)}s ${actionText}`;
}

function toggleAutoPause() {
  if (state.auto.mode === "idle") return;
  state.auto.paused = !state.auto.paused;
  $("pauseAutoBtn").textContent = state.auto.paused ? "恢复" : "暂停";
  if (state.auto.paused) {
    $("interactionCountdown").textContent = "已暂停";
  } else {
    updateAutoCountdown(state.auto.mode === "skill" ? "后自动执行" : "后默认继续");
  }
}

function pauseAutoWindow() {
  if (state.auto.mode === "idle") return;
  state.auto.paused = true;
  $("pauseAutoBtn").textContent = "恢复";
  $("interactionCountdown").textContent = "已暂停";
}

function continueNow() {
  if (state.auto.mode === "idle") return;
  const next = state.auto.callback;
  clearAutoWindow();
  if (next) next();
}

function clearAutoWindow() {
  if (state.auto.timerId) {
    window.clearInterval(state.auto.timerId);
  }
  state.auto = {
    mode: "idle",
    remaining: 0,
    paused: false,
    timerId: null,
    callback: null,
  };
  $("interactionPanel").classList.add("hidden");
}

async function submitDefaultFeedback() {
  if (!state.currentSubtask) return;
  const result = await api(`/api/subtasks/${state.currentSubtask.id}/feedback`, {
    method: "POST",
    body: JSON.stringify({
      rating: "normal",
      reasons: [],
      comment: "Auto-continued because the user did not provide subtask feedback within the interaction window.",
      source: "system_default",
      is_explicit: false,
      checkpoint_status: "ready",
      checkpoint_reasons: [],
      refinement_instructions: "",
    }),
  }).catch((error) => {
    showError(error);
    return null;
  });
  if (!result) return;
  state.lastUpgradeTags = result.skill_update?.enhancement_tags || [];
  state.latestUpgrade = result.skill_upgrade || null;
  state.taskDetail = await api(`/api/tasks/${state.taskId}`);
  renderTask();
  await loadSkillLibrary();
}

async function loadSkillLibrary() {
  const query = state.taskId ? `?task_id=${encodeURIComponent(state.taskId)}` : "";
  const result = await api(`/api/skill-library${query}`).catch(() => null);
  if (!result) return;
  state.skillLibrary = result;
  renderSkillLibrary();
}

function selectLibraryCategory(category) {
  state.skillLibraryCategory = category;
  state.selectedLibrarySkillId = null;
  renderSkillLibrary();
}

function renderSkillLibrary() {
  if (!state.skillLibrary) return;
  document.querySelectorAll("[data-library-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.libraryTab === state.skillLibraryCategory);
  });
  const skills = state.skillLibrary.categories?.[state.skillLibraryCategory] || [];
  if (!state.selectedLibrarySkillId && skills[0]) {
    state.selectedLibrarySkillId = skills[0].id;
  }
  $("libraryList").innerHTML = skills.length
    ? skills.map((skill) => `<article class="library-item ${skill.id === state.selectedLibrarySkillId ? "active" : ""}" data-library-skill="${skill.id}">
        <div class="skill-id">${escapeHtml(skill.scope)} · ${escapeHtml(skill.origin)}</div>
        <h4>${escapeHtml(skill.name)}</h4>
        <p>${escapeHtml(skill.description || "")}</p>
      </article>`).join("")
    : `<article class="library-item"><p>当前分类暂无 skill。</p></article>`;
  document.querySelectorAll("[data-library-skill]").forEach((item) => {
    item.addEventListener("click", () => {
      state.selectedLibrarySkillId = item.dataset.librarySkill;
      renderSkillLibrary();
    });
  });
  const selected = (state.skillLibrary.skills || []).find((skill) => skill.id === state.selectedLibrarySkillId);
  renderSkillLibraryDetail(selected);
}

function renderSkillLibraryDetail(skill) {
  if (!skill) {
    $("libraryDetail").innerHTML = "<h3>Skill detail</h3><p>当前分类暂无 skill。</p>";
    return;
  }
  const metrics = skill.metrics || {};
  $("libraryDetail").innerHTML = `<h3>Skill detail</h3>
    <h2>${escapeHtml(skill.name)}</h2>
    <p>${escapeHtml(skill.description || "")}</p>
    <h3>Steps</h3>
    <ol>${(skill.steps || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>
    <h3>Workflow</h3>
    <ol>${(skill.workflow || []).map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>
    <h3>Metrics</h3>
    <div class="metric-grid">
      <div class="metric"><span>Success Rate</span><strong>${metrics.success_rate ?? 0}%</strong></div>
      <div class="metric"><span>Stability</span><strong>${metrics.stability ?? 0}%</strong></div>
      <div class="metric"><span>Avg. Runtime</span><strong>${metrics.avg_runtime ?? 0}s</strong></div>
      <div class="metric"><span>Usage</span><strong>${metrics.usage_count ?? 0}</strong></div>
    </div>`;
}

function setCharacterState(value) {
  $("characterState").textContent = value;
  $("character").className = `character ${value || "idle"}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function collectFinalResult(subtasks) {
  const answers = subtasks.map((subtask) => subtask.user_answer || subtask.result).filter(Boolean);
  if (!answers.length) return "暂无最终结果";
  return [...answers].reverse().find((answer) => answer.includes("简单去哪玩推荐") || answer.includes("首选：")) || answers.at(-1);
}

function showError(error) {
  const message = error?.message || "请求失败";
  $("taskStatus").textContent = window.location.protocol === "file:"
    ? `后端未连接：${message}`
    : `错误：${message}`;
}

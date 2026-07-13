const API_BASE_FROM_URL = new URLSearchParams(window.location.search).get("api");
const TASK_ID_FROM_URL = new URLSearchParams(window.location.search).get("task");
if (API_BASE_FROM_URL) localStorage.setItem("openclaw_api_base", API_BASE_FROM_URL);
const STORED_API_BASE = localStorage.getItem("openclaw_api_base");
const API_BASE = API_BASE_FROM_URL || (window.location.protocol === "file:" ? (STORED_API_BASE || "http://127.0.0.1:8790") : "");
const NO_SKILL_ID = "__no_skill__";
const LAST_TASK_ID_KEY = "openclaw_last_task_id";
const AUTO_EXECUTE_DELAY_MS = 100000;
const AUTO_ACCEPT_DELAY_MS = 300000;
const LONG_EXECUTION_STATUS_SYNC_MS = 0;

const state = {
  detail: null,
  current: null,
  selectedSkillId: null,
  executing: false,
  autoTimer: null,
  autoTimerKey: "",
  artifacts: [],
  eventSource: null,
};

const $ = (id) => document.getElementById(id);

window.addEventListener("DOMContentLoaded", () => {
  $("startBtn").addEventListener("click", startTask);
  $("terminateBtn").addEventListener("click", terminateTask);
  $("executeBtn").addEventListener("click", executeCurrent);
  $("acceptBtn").addEventListener("click", () => submitFeedback(true));
  $("rejectBtn").addEventListener("click", () => submitFeedback(false));
  $("finalBtn").addEventListener("click", () => submitFinalEvaluation(true));
  $("finalRejectBtn").addEventListener("click", () => submitFinalEvaluation(false));
  $("refreshArtifactsBtn").addEventListener("click", () => loadArtifactsForCurrentTask());
  loadLlmStatus();
  restoreLastTask();
});

async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || data.error || "request failed");
  return data;
}

async function startTask() {
  clearAutoTimer();
  const question = $("taskInput").value.trim();
  if (!question) return;
  setStatus("planning");
  state.detail = await api("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ question }),
  }).catch(showError);
  if (!state.detail) return;
  rememberTask();
  $("trace").innerHTML = "";
  $("answer").textContent = "暂无";
  state.artifacts = [];
  renderArtifacts([]);
  $("skillUpdate").textContent = "Accept：如果本轮没有使用 skill，则从 trace 蒸馏新 skill。Reject：用反馈修复当前 skill 或生成修复草稿。";
  $("valueGate").textContent = "等待反馈后显示";
  setFeedbackStatus("等待反馈");
  renderValueAnimator(null, false);
  render();
}

function render() {
  const detail = state.detail;
  if (!detail) return;
  setStatus(detail.task.status);
  const subtasks = detail.subtasks || [];
  const index = Math.min(detail.task.current_subtask_index || 0, Math.max(0, subtasks.length - 1));
  state.current = subtasks[index] || null;
  $("subtasks").innerHTML = subtasks.map((subtask, itemIndex) => {
    const cls = [itemIndex === index ? "active" : "", subtask.status === "completed" ? "done" : ""].filter(Boolean).join(" ");
    return `<article class="subtask ${cls}">
      <div class="skill-id">Subtask ${subtask.index} · ${escapeHtml(subtask.status)}</div>
      <p>${escapeHtml(subtask.goal)}</p>
      <div class="subtask-stats">
        <span class="stat-chip">Trace ${escapeHtml(subtask.stats?.trace_count ?? 0)} 条</span>
        <span class="stat-chip">Feedback ${escapeHtml(subtask.stats?.feedback_count ?? 0)} 条</span>
        <span class="stat-chip">Execution ${escapeHtml(subtask.stats?.execution_count ?? 0)} 次</span>
      </div>
    </article>`;
  }).join("");

  if (!state.current) {
    $("subtaskTitle").textContent = "等待任务";
    $("skills").innerHTML = "";
    clearAutoTimer();
    return;
  }

  $("subtaskTitle").textContent = `Subtask ${state.current.index}: ${state.current.goal}`;
  state.selectedSkillId = state.current.selected_skill_id || state.current.candidate_skill_ids?.[0] || NO_SKILL_ID;
  renderSkills(state.current.candidate_skills || []);
  const canExecute = ["skill_selection", "pending", "failed"].includes(state.current.status);
  $("executeBtn").disabled = !canExecute;
  $("acceptBtn").disabled = state.current.status !== "waiting_feedback" || state.executing;
  $("rejectBtn").disabled = state.current.status !== "waiting_feedback" || state.executing;
  $("finalBtn").disabled = detail.task.status !== "awaiting_final_evaluation";
  $("finalRejectBtn").disabled = detail.task.status !== "awaiting_final_evaluation";
  $("terminateBtn").disabled = !state.detail?.task || ["completed", "terminated"].includes(detail.task.status);
  const answerText = state.current.user_answer || state.current.result || "";
  if (answerText) {
    $("answer").textContent = answerText;
  } else if (["waiting_feedback", "completed", "failed"].includes(state.current.status)) {
    $("answer").textContent = "本次执行没有返回有效结果；请 Reject 该结果，或重新执行当前子任务。";
  } else if (!state.executing) {
    $("answer").textContent = "暂无";
  }
  state.artifacts = detail.artifacts || state.artifacts || [];
  renderArtifacts(state.artifacts);
  renderValueAnimator(currentAnimatorValue(), state.current.status === "running");
  const latestGate = latestValueGateForCurrentSubtask();
  if (latestGate) renderValueGate(latestGate);
  else if (!state.executing) $("valueGate").textContent = "等待反馈后显示";
  renderTaskSkillSummary();
  scheduleAutoAdvance();
}

function renderSkills(skills) {
  $("skills").innerHTML = skills.map((skill) => {
    const active = skill.id === state.selectedSkillId ? "active" : "";
    const tags = (skill.tags || []).slice(0, 5).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
    const similarity = skill.recommendation_similarity || similarityFromScore(skill.recommendation_score);
    return `<article class="skill-card ${active}" data-skill="${skill.id}">
      <div class="skill-id">${escapeHtml(skill.id)} · 相似度 ${escapeHtml(similarity.percent)}%</div>
      <h3>${escapeHtml(skill.name)}</h3>
      <p>${escapeHtml(skillCardDescription(skill))}</p>
      ${tags}
    </article>`;
  }).join("");
  document.querySelectorAll("[data-skill]").forEach((card) => {
    card.addEventListener("click", () => selectSkill(card.dataset.skill));
  });
}

function skillCardDescription(skill) {
  const text = skill.description || skill.activation_condition || skill.recommendation_reason || "";
  const blocked = ["按关键词", "score=", "标签：", "相似度排序", "task-scope"];
  if (!blocked.some((item) => text.includes(item))) return text;
  return purposeFromSkillContent(skill.content) || "用于当前子任务的任务级 skill。";
}

function purposeFromSkillContent(content = "") {
  const match = String(content || "").match(/## 用途\s+([\s\S]*?)(?=\n## |\n[a-z_]+:|$)/);
  return match?.[1]?.replace(/^[-*]\s*/gm, "").trim().split("\n").filter(Boolean).join(" ").slice(0, 180) || "";
}

async function selectSkill(skillId) {
  clearAutoTimer();
  state.selectedSkillId = skillId;
  renderSkills(state.current.candidate_skills || []);
  renderValueAnimator(currentAnimatorValue(), false);
  await api(`/api/subtasks/${state.current.id}/select-skill`, {
    method: "POST",
    body: JSON.stringify({ skill_id: skillId }),
  }).catch(showError);
}

async function executeCurrent(options = {}) {
  if (!state.current) return;
  clearAutoTimer();
  state.executing = true;
  setStatus("executing");
  setFeedbackStatus(options.feedbackStatus || "执行中，等待 OpenClaw 返回");
  $("trace").innerHTML = "";
  $("answer").textContent = "执行中...";
  $("valueGate").textContent = "执行完成并提交反馈后显示";
  $("executeBtn").disabled = true;
  $("acceptBtn").disabled = true;
  $("rejectBtn").disabled = true;
  renderValueAnimator(currentAnimatorValue(), true);
  const result = await api(`/api/subtasks/${state.current.id}/execute`, {
    method: "POST",
    body: JSON.stringify({ skill_id: state.selectedSkillId }),
  }).catch(showError);
  if (result) streamExecution(result.execution.id);
  else {
    state.executing = false;
    render();
  }
}

function streamExecution(executionId) {
  const source = new EventSource(`${API_BASE}/api/executions/${executionId}/stream`);
  state.eventSource = source;
  let settled = false;
  const watchdog = LONG_EXECUTION_STATUS_SYNC_MS > 0 ? window.setTimeout(() => {
    if (settled) return;
    pollTaskUntilExecutionSettles("任务执行时间较长，正在同步后端状态；不会自动终止。");
  }, LONG_EXECUTION_STATUS_SYNC_MS) : null;
  source.addEventListener("trace", (event) => {
    const trace = JSON.parse(event.data);
    $("trace").insertAdjacentHTML("beforeend", `<article class="trace-card">
      <div class="trace-step">Round ${trace.step_index} · ${escapeHtml(trace.character_state)}</div>
      <strong>Thinking</strong>
      <p>${escapeHtml(trace.thinking_summary)}</p>
      <strong>Action</strong>
      <p>${escapeHtml(trace.action)}</p>
    </article>`);
  });
  source.addEventListener("execution_complete", async () => {
    settled = true;
    if (watchdog) window.clearTimeout(watchdog);
    source.close();
    state.eventSource = null;
    state.executing = false;
    state.detail = await api(`/api/tasks/${state.detail.task.id}`);
    rememberTask();
    render();
    await loadArtifactsForCurrentTask({ silent: true });
    setFeedbackStatus("等待 Accept / Reject");
    setStatus("waiting_feedback");
  });
  source.onerror = () => {
    settled = true;
    if (watchdog) window.clearTimeout(watchdog);
    source.close();
    state.eventSource = null;
    pollTaskUntilExecutionSettles("执行流中断，正在主动拉取后端状态...");
  };
}

async function pollTaskUntilExecutionSettles(message, attempts = 24) {
  if (!state.detail?.task?.id) return;
  setFeedbackStatus(message);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const detail = await api(`/api/tasks/${state.detail.task.id}`).catch(showError);
    if (!detail) break;
    state.detail = detail;
    rememberTask();
    const currentId = state.current?.id;
    const current = detail.subtasks?.find((item) => item.id === currentId)
      || detail.subtasks?.[detail.task.current_subtask_index || 0];
    const stillRunning = current?.status === "running";
    state.executing = stillRunning;
    render();
    if (!stillRunning) {
      await loadArtifactsForCurrentTask({ silent: true });
      setFeedbackStatus(current?.status === "waiting_feedback" ? "等待 Accept / Reject" : `当前状态：${current?.status || detail.task.status}`);
      return;
    }
    await delay(5000);
  }
  state.executing = false;
  setStatus("execution unknown");
  setFeedbackStatus("后端仍显示执行中；请终止任务或检查 OpenClaw 日志。");
  renderValueAnimator(currentAnimatorValue(), false);
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function terminateTask() {
  if (!state.detail?.task?.id) return;
  clearAutoTimer();
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  state.executing = false;
  setFeedbackStatus("正在终止任务...");
  const detail = await api(`/api/tasks/${state.detail.task.id}/terminate`, {
    method: "POST",
    body: JSON.stringify({ reason: "user_terminated" }),
  }).catch(showError);
  if (!detail) return;
  state.detail = detail;
  render();
  setFeedbackStatus("任务已终止。可以输入新任务重新开始。");
}

async function submitFeedback(accepted) {
  if (!state.current) return;
  clearAutoTimer();
  setFeedbackStatus(accepted ? "提交 Accept 中..." : "提交 Reject 并修复中...");
  $("acceptBtn").disabled = true;
  $("rejectBtn").disabled = true;
  const payload = {
    rating: accepted ? "good" : "bad",
    reasons: accepted ? [] : selectedRejectReasons(),
    comment: $("feedbackText").value.trim(),
    source: "user",
    is_explicit: true,
    checkpoint_status: accepted ? "ready" : "not_ready",
    checkpoint_reasons: accepted ? [] : ["Incomplete content"],
    refinement_instructions: accepted ? "" : $("feedbackText").value.trim(),
  };
  const result = await api(`/api/subtasks/${state.current.id}/feedback`, {
    method: "POST",
    body: JSON.stringify(payload),
  }).catch((error) => {
    showError(error);
    setFeedbackStatus(`反馈失败：${error.message || error}`);
    render();
    return null;
  });
  if (!result) return;
  renderSkillEvolution(result);
  renderValueGate(result.feedback?.value_gate || {});
  setFeedbackStatus(accepted ? "Accept 已记录，Skill Update 已生成" : "Reject 已记录，Skill 已升级，准备重新执行当前 Subtask");
  $("feedbackText").value = "";
  state.detail = await api(`/api/tasks/${state.detail.task.id}`);
  rememberTask();
  render();
  if (!accepted) {
    const repairedSkillId = result.skill_update?.new_skill_id || result.skill_update?.skill_id || state.current?.selected_skill_id;
    if (repairedSkillId) state.selectedSkillId = repairedSkillId;
    renderSkills(state.current?.candidate_skills || []);
    await executeCurrent({ feedbackStatus: "已使用升级后的 skill 重新执行当前 Subtask" });
  }
}

async function restoreLastTask() {
  const taskId = TASK_ID_FROM_URL || localStorage.getItem(LAST_TASK_ID_KEY);
  if (!taskId || state.detail) return;
  const detail = await api(`/api/tasks/${taskId}`).catch(() => null);
  if (!detail) return;
  state.detail = detail;
  state.artifacts = detail.artifacts || [];
  rememberTask();
  render();
  await loadArtifactsForCurrentTask({ silent: true });
  setFeedbackStatus("已恢复最近任务，可继续刷新生成文件或下载 PPTX");
}

function rememberTask() {
  if (state.detail?.task?.id) localStorage.setItem(LAST_TASK_ID_KEY, state.detail.task.id);
}

async function loadArtifactsForCurrentTask(options = {}) {
  const taskId = state.detail?.task?.id || localStorage.getItem(LAST_TASK_ID_KEY);
  if (!taskId) {
    setFeedbackStatus("当前没有可刷新生成文件的任务");
    return [];
  }
  if (!options.silent) setFeedbackStatus("正在刷新生成文件...");
  const result = await api(`/api/tasks/${taskId}/artifacts`).catch((error) => {
    showError(error);
    setFeedbackStatus(`刷新生成文件失败：${error.message || error}`);
    return null;
  });
  if (!result) return [];
  state.artifacts = result.artifacts || [];
  if (state.detail?.task?.id === taskId) state.detail.artifacts = state.artifacts;
  renderArtifacts(state.artifacts);
  if (!options.silent) {
    setFeedbackStatus(state.artifacts.length ? `已加载 ${state.artifacts.length} 个生成文件` : "当前任务暂无生成文件");
  }
  return state.artifacts;
}

async function loadLlmStatus() {
  const status = await api("/api/llm/status").catch(() => null);
  if (!status) {
    $("llmStatus").textContent = "LLM: unavailable";
    return;
  }
  $("llmStatus").textContent = status.enabled
    ? `LLM: ${status.provider} · ${status.model}`
    : "LLM: local deterministic";
}

function renderValueGate(valueGate) {
  if (!valueGate || typeof valueGate.V === "undefined") {
    $("valueGate").textContent = "暂无 Value Gate";
    return;
  }
  $("valueGate").innerHTML = `<div class="value-score">
      <span>本轮 Value Gate：V = y * Φ</span>
      <strong>${escapeHtml(valueGate.V)} / ${escapeHtml(valueGate.delta)}</strong>
      <span>${valueGate.pass ? "PASS" : "NOT PASS"} · y=${escapeHtml(valueGate.y)} · Φ=${escapeHtml(valueGate.Phi ?? "-")}</span>
    </div>
    <div class="mec-grid">
      <div><span>M 任务匹配度</span><strong>${escapeHtml(valueGate.M ?? "-")}</strong><p>${escapeHtml(valueGate.scoring?.rationale?.M || "")}</p></div>
      <div><span>E 执行效率</span><strong>${escapeHtml(valueGate.E ?? "-")}</strong><p>${escapeHtml(valueGate.scoring?.rationale?.E || "")}</p></div>
      <div><span>C 修复成本</span><strong>${escapeHtml(valueGate.C ?? "-")}</strong><p>${escapeHtml(valueGate.scoring?.rationale?.C || "")}</p></div>
    </div>
    <p class="skill-id">M/E/C 打分来源：${valueGate.scoring?.llm_used ? `LLM · ${escapeHtml(valueGate.scoring.model || valueGate.scoring.provider || "")}` : `Fallback · ${escapeHtml(valueGate.scoring?.error || "本地可解释估算")}`}</p>
    <pre>${escapeHtml(JSON.stringify(valueGate, null, 2))}</pre>`;
}

function renderSkillEvolution(result) {
  const update = result.skill_update || {};
  const upgrade = result.skill_upgrade || {};
  const promotion = result.seed_promotion || {};
  const details = update.upgrade_details || upgrade.upgrade_details || legacyUpgradeDetails(update, upgrade, result.feedback);
  const tags = renderEnhancementTags(update.enhancement_tags || upgrade.enhancement_tags || [], details);
  $("skillUpdate").innerHTML = `<article>
      <div class="skill-id">${escapeHtml(update.mode || "feedback_logged")} · ${escapeHtml(update.new_skill_id || update.skill_id || "")}</div>
      <div class="upgrade-summary">
        <strong>本次升级结论</strong>
        <p>${escapeHtml(concreteUpgradeSummary(details, update, upgrade))}</p>
        <span class="pill">${escapeHtml(details.upgrade_type || update.mode || "Skill Update")}</span>
      </div>
      <p>是否调用模型生成补丁：${update.llm_used ? "是" : "否"}${update.llm_error ? ` · ${escapeHtml(update.llm_error)}` : ""}</p>
      ${tags ? `<div class="enhancement-focus"><strong>增强标签</strong><p>${tags}</p></div>` : ""}
      <div class="upgrade-minor">
        <strong>究竟升级了哪些</strong>
        ${renderChangedItems(details.changed_items || [])}
      </div>
      <strong>新增执行规则</strong>
      ${renderRuleList(details.added_rules || [])}
      <strong>输出要求变化</strong>
      ${renderRuleList(details.output_contract_changes || [])}
      <strong>影响的 Skill 区块 / 字段</strong>
      <p>${renderInlineList(details.affected_sections || []) || "无"}</p>
      <strong>为什么升级</strong>
      <p>${escapeHtml(update.reason || upgrade.reason || "记录反馈，未生成 patch")}</p>
      <strong>来自哪条 feedback</strong>
      <p>${escapeHtml(result.feedback?.id || upgrade.source_feedback?.feedback_id || "无")} ${details.source_feedback_text ? `· ${escapeHtml(details.source_feedback_text)}` : ""}</p>
      <strong>是否进入长期种子 Skill 库</strong>
      <p>${renderPromotionText(promotion)}</p>
      <details>
        <summary>查看升级前 / 升级后原始摘要</summary>
        <div class="before-after">
          <div>
            <strong>升级前</strong>
            <p>${escapeHtml(details.before || update.before_summary || upgrade.before_summary || "无")}</p>
          </div>
          <div>
            <strong>升级后</strong>
            <p>${escapeHtml(details.after || update.after_summary || upgrade.after_summary || "无")}</p>
          </div>
        </div>
      </details>
    </article>`;
}

function concreteUpgradeSummary(details = {}, update = {}, upgrade = {}) {
  const changes = details.changed_items || [];
  const added = changes.filter((item) => String(item.area || "").includes("新增") || String(item.before || "").includes("没有")).map((item) => item.after).filter(Boolean);
  const modified = changes.filter((item) => String(item.area || "").includes("输出") || String(item.area || "").includes("结构") || String(item.area || "").includes("摘要")).map((item) => item.after).filter(Boolean);
  const deleted = changes.filter((item) => String(item.area || "").includes("删除") || String(item.after || "").includes("删除")).map((item) => item.after).filter(Boolean);
  const improved = specificEnhancementTags(details.enhancement_tags || update.enhancement_tags || upgrade.enhancement_tags || []);
  const parts = [];
  if (added.length) parts.push(`增加：${added.slice(0, 2).join("；")}`);
  if (modified.length) parts.push(`修改：${modified.slice(0, 2).join("；")}`);
  if (deleted.length) parts.push(`删除：${deleted.slice(0, 1).join("；")}`);
  if (improved.length) parts.push(`提升：${improved.slice(0, 2).join("；")}`);
  return parts.join("。") || details.summary || update.reason || upgrade.reason || "已记录本轮 skill 更新。";
}

function renderChangedItems(items) {
  if (!items.length) return `<div class="upgrade-empty">暂无结构化改动项。</div>`;
  return `<div class="upgrade-change-list">${items.map((item, index) => `<section class="upgrade-change">
    <div class="upgrade-index">${index + 1}</div>
    <div>
      <h4>${escapeHtml(item.area || "改动项")}</h4>
      <p><span>升级前</span>${escapeHtml(item.before || "无明确约束")}</p>
      <p><span>升级后</span>${escapeHtml(item.after || "无")}</p>
      <p><span>原因</span>${escapeHtml(item.why || "根据本轮反馈更新")}</p>
    </div>
  </section>`).join("")}</div>`;
}

function renderRuleList(items) {
  if (!items.length) return `<div class="upgrade-empty">无新增。</div>`;
  return `<ol class="upgrade-rules">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>`;
}

function renderInlineList(items) {
  return items.map((item) => `<span class="tag">${escapeHtml(item)}</span>`).join("");
}

function renderEnhancementTags(tags, details = {}) {
  const source = specificEnhancementTags(tags.length ? tags : details.enhancement_tags || []);
  return source.map((tag, index) => {
    const text = String(tag || "");
    const withDetail = text.includes("：") || text.includes(":")
      ? text
      : `${text}：${details.changed_items?.[index]?.after || details.summary || "根据本轮反馈形成具体增强点"}`;
    return `<span class="tag enhanced-tag">${escapeHtml(withDetail)}</span>`;
  }).join("");
}

function specificEnhancementTags(tags = []) {
  return [...new Set(tags.map((tag) => String(tag || "").trim()).filter((tag) => tag && !isGenericEnhancementTag(tag)))];
}

function isGenericEnhancementTag(tag) {
  const text = String(tag || "").trim();
  const genericTags = [
    "目标理解增强：更严格对齐子任务目标与用户原始问题",
    "反馈适应增强：把本轮不满意原因转成 skill 优化方向",
    "反馈适应增强：把用户自由反馈转成下一轮约束",
    "内容准确性增强：修正输出内容与事实/要求不一致的问题",
    "用户偏好对齐增强：按用户偏好的语气、风格和详细度调整输出",
    "输出结构增强：让结果更清晰分段、顺序更容易执行",
    "简洁度控制增强：减少不必要复杂度，保留关键行动",
    "细节丰富度增强：补充用户需要的步骤、背景和约束",
    "格式遵循增强：按用户要求的格式组织结果",
    "关键点覆盖增强：补齐用户指出或任务隐含的重点",
    "工具选择增强：减少不必要或错误的工具使用",
  ];
  return genericTags.includes(text);
}

function legacyUpgradeDetails(update, upgrade, feedback) {
  return {
    summary: update.reason || upgrade.reason || "已记录本轮 skill 更新。",
    upgrade_type: update.mode || upgrade.mode || "Skill Update",
    changed_items: [
      {
        area: "摘要变化",
        before: update.before_summary || upgrade.before_summary || "无",
        after: update.after_summary || upgrade.after_summary || "无",
        why: feedback?.comment || update.reason || upgrade.reason || "来自本轮反馈。",
      },
    ],
    added_rules: [],
    output_contract_changes: [],
    affected_sections: [],
    source_feedback_text: feedback?.comment || "",
  };
}

function renderArtifacts(artifacts) {
  if (!artifacts.length) {
    $("artifacts").innerHTML = `<div class="artifact-empty">暂无。PPTX 通常会在“生成 PPTX 文件 / 保存为可下载 Artifact”这一步完成后出现。</div>`;
    return;
  }
  $("artifacts").innerHTML = artifacts.map((artifact) => {
    const downloadUrl = artifactUrl(artifact.download_url);
    const filename = artifact.filename || "openclaw-generated.pptx";
    return `<article class="artifact-card">
    <div>
      <strong>${escapeHtml(artifact.title || artifact.filename)}</strong>
      <p>${escapeHtml(artifact.type)} · ${escapeHtml(formatBytes(artifact.size_bytes || 0))}</p>
    </div>
    <div class="artifact-actions">
      <button type="button" data-artifact-view="${escapeHtml(artifactUrl(artifact.view_url))}">查看 PPT</button>
      <a href="${escapeHtml(downloadUrl)}" download="${escapeHtml(filename)}" data-artifact-download-link="${escapeHtml(downloadUrl)}">下载 PPTX</a>
    </div>
  </article>`;
  }).join("");
  document.querySelectorAll("[data-artifact-view]").forEach((button) => {
    button.addEventListener("click", () => openArtifactPreview(button.dataset.artifactView));
  });
  document.querySelectorAll("[data-artifact-download-link]").forEach((link) => {
    link.addEventListener("click", () => setFeedbackStatus("已向浏览器发送 PPTX 下载请求..."));
  });
}

function artifactUrl(path) {
  if (!path) return "#";
  if (/^https?:\/\//.test(path)) return path;
  return `${API_BASE}${path}`;
}

function openArtifactPreview(url) {
  if (!url || url === "#") {
    setFeedbackStatus("这个文件暂时没有查看地址");
    return;
  }
  setFeedbackStatus("正在进入 PPT 预览页...");
  window.location.href = url;
}

async function downloadArtifactFile(url) {
  if (!url || url === "#") {
    setFeedbackStatus("这个文件暂时没有下载地址");
    return;
  }
  setFeedbackStatus("正在请求 PPTX 下载...");
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const filename = filenameFromDisposition(response.headers.get("content-disposition")) || "openclaw-generated.pptx";
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    setFeedbackStatus(`已请求下载：${filename}`);
  } catch (error) {
    setFeedbackStatus(`下载失败：${error.message || error}，已尝试直接打开下载地址`);
    window.location.href = url;
  }
}

function filenameFromDisposition(disposition = "") {
  const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

function renderPromotionText(promotion) {
  if (!promotion || typeof promotion.promoted === "undefined") return "未触发。条件：用户 Accept 且 Value Gate > δ。";
  if (!promotion.promoted) return escapeHtml(promotion.reason || "未晋升。");
  return [
    `已晋升：${promotion.seed_skill_name || promotion.seed_skill_id}`,
    `seed id: ${promotion.seed_skill_id}`,
    `path: ${promotion.seed_skill_path || "未返回"}`,
    promotion.reason || "",
  ].map(escapeHtml).join("<br>");
}

function renderTaskSkillSummary() {
  const box = $("taskSkillSummary");
  if (!box) return;
  if (!state.detail?.task) {
    box.innerHTML = "";
    return;
  }
  const status = state.detail.task.status;
  if (!["awaiting_final_evaluation", "completed"].includes(status)) {
    box.innerHTML = `<div class="task-skill-hint">所有子任务完成后，这里会按 skill 汇总本轮升级、Trace 和 Feedback。</div>`;
    return;
  }
  const groups = groupedSkillUpgrades();
  if (!groups.length) {
    box.innerHTML = `<div class="task-skill-hint">本轮任务没有生成 skill 升级记录。</div>`;
    return;
  }
  box.innerHTML = `<h3>本任务 Skill 升级汇总</h3>
    <div class="task-skill-grid">
      ${groups.map(renderTaskSkillCard).join("")}
    </div>`;
}

function groupedSkillUpgrades() {
  const upgrades = state.detail?.skill_upgrades || [];
  const grouped = new Map();
  for (const upgrade of upgrades) {
    const skillId = upgrade.skill_id || "unknown_skill";
    if (!grouped.has(skillId)) {
      grouped.set(skillId, {
        skill_id: skillId,
        skill_name: skillNameForId(skillId),
        upgrades: [],
        feedback_ids: new Set(),
        subtask_ids: new Set(),
        trace_ids: new Set(),
      });
    }
    const group = grouped.get(skillId);
    group.upgrades.push(upgrade);
    if (upgrade.feedback_id) group.feedback_ids.add(upgrade.feedback_id);
    if (upgrade.source_feedback?.feedback_id) group.feedback_ids.add(upgrade.source_feedback.feedback_id);
    if (upgrade.subtask_id) group.subtask_ids.add(upgrade.subtask_id);
  }
  for (const group of grouped.values()) {
    for (const execution of state.detail?.executions || []) {
      if (!group.subtask_ids.has(execution.subtask_id)) continue;
      (execution.trace_ids || []).forEach((id) => group.trace_ids.add(id));
    }
  }
  return [...grouped.values()];
}

function renderTaskSkillCard(group) {
  const changes = group.upgrades.flatMap((upgrade) => {
    const details = upgrade.upgrade_details || {};
    const items = details.changed_items || [];
    if (items.length) return items.map((item) => `${item.area || "改动"}：${item.after || item.why || ""}`).filter(Boolean);
    return [
      ...(details.added_rules || []).map((item) => `新增规则：${item}`),
      ...(details.output_contract_changes || []).map((item) => `输出变化：${item}`),
      ...specificEnhancementTags(upgrade.enhancement_tags || []).map((item) => `提升：${item}`),
    ];
  }).filter(Boolean);
  const tags = specificEnhancementTags(group.upgrades.flatMap((upgrade) => upgrade.enhancement_tags || upgrade.upgrade_details?.enhancement_tags || [])).slice(0, 4);
  return `<article class="task-skill-card">
    <div class="skill-id">${escapeHtml(group.skill_id)}</div>
    <h4>${escapeHtml(group.skill_name || group.skill_id)}</h4>
    <div class="task-skill-metrics">
      <span>Trace ${escapeHtml(group.trace_ids.size)} 条</span>
      <span>Feedback ${escapeHtml(group.feedback_ids.size)} 条</span>
      <span>升级 ${escapeHtml(group.upgrades.length)} 次</span>
    </div>
    ${tags.length ? `<p class="task-skill-tags">${tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</p>` : ""}
    <strong>具体升级</strong>
    <ul>${(changes.length ? changes : ["无结构化升级项"]).slice(0, 6).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
  </article>`;
}

function skillNameForId(skillId) {
  const candidates = [
    ...(state.current?.candidate_skills || []),
    ...((state.detail?.subtasks || []).flatMap((subtask) => subtask.candidate_skills || [])),
  ];
  const candidate = candidates.find((skill) => skill.id === skillId);
  if (candidate?.name) return candidate.name;
  const snapshot = (state.detail?.snapshots || []).find((item) => item.skill_id === skillId);
  if (snapshot?.content) {
    const name = snapshot.content.match(/^name:\s*(.+)$/m)?.[1]?.trim();
    if (name) return name;
    const title = snapshot.content.match(/^#\s*(.+)$/m)?.[1]?.trim();
    if (title) return title.replace(/技能$/, "");
  }
  return skillId;
}

function renderValueAnimator(value, active) {
  if (!value) {
    $("valueAnimator").className = "value-animator idle";
    $("valueAnimator").textContent = "等待选择 skill";
    return;
  }
  const phi = Number(value.phi ?? value.Phi ?? 0);
  const label = value.label || (typeof value.Phi !== "undefined" ? "本轮执行 Φ" : "Skill 预估 Φ");
  const size = Math.round(12 + Math.max(0, Math.min(1, phi)) * 28);
  const squares = Array.from({ length: 8 }, (_, index) => {
    const scale = Math.max(0.55, 1 - Math.abs(index - 3) * 0.08);
    const itemSize = Math.round(size * scale);
    return `<span class="value-square" style="width:${itemSize}px;height:${itemSize}px"></span>`;
  }).join("");
  $("valueAnimator").className = `value-animator ${active ? "active" : ""}`;
  $("valueAnimator").innerHTML = `<div class="value-meta">
      <strong>${escapeHtml(label)}=${escapeHtml(phi || "-")}</strong>
      <span>M=${escapeHtml(value.M ?? "-")} · E=${escapeHtml(value.E ?? "-")} · C=${escapeHtml(value.C ?? "-")}</span>
      ${value.source ? `<span>${escapeHtml(value.source)}</span>` : ""}
    </div>
    <div class="square-track">${squares}</div>`;
}

function currentAnimatorValue() {
  const gate = latestValueGateForCurrentSubtask();
  if (gate) {
    return {
      ...gate,
      label: "本轮执行 Φ",
      source: "来自当前子任务最近一次 feedback 的 Value Gate",
    };
  }
  const skillValue = selectedSkillValue();
  if (!skillValue) return null;
  return {
    ...skillValue,
    label: "Skill 预估 Φ",
    source: "来自 skill 推荐阶段的历史指标预估，可能和执行后 Value Gate 不同",
  };
}

function latestValueGateForCurrentSubtask() {
  if (!state.current?.id) return null;
  const feedback = (state.detail?.feedback || [])
    .filter((item) => item.subtask_id === state.current.id && item.value_gate && typeof item.value_gate.Phi !== "undefined")
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))
    .at(-1);
  return feedback?.value_gate || null;
}

function selectedSkillValue() {
  const skill = (state.current?.candidate_skills || []).find((item) => item.id === state.selectedSkillId);
  return skill?.skill_value || null;
}

function similarityFromScore(score) {
  const normalized = Math.max(0, Math.min(1, Number(score || 0) / 30));
  return {
    raw_score: score || 0,
    normalized: Math.round(normalized * 1000) / 1000,
    percent: Math.round(normalized * 100),
  };
}

function selectedRejectReasons() {
  const text = $("feedbackText").value.trim();
  if (text.includes("格式")) return ["Wrong Format"];
  if (text.includes("遗漏") || text.includes("缺")) return ["Missing Key Points"];
  if (text.includes("复杂")) return ["Too Complex"];
  if (text.includes("简单")) return ["Too Simple"];
  if (text.includes("风格")) return ["Style Mismatch"];
  if (text.includes("工具")) return ["Tool Misuse"];
  if (text.includes("结构")) return ["Poor Structure"];
  if (text.includes("内容") || text.includes("错误")) return ["Wrong Content"];
  return ["Goal Mismatch"];
}

function setFeedbackStatus(value) {
  $("feedbackStatus").textContent = value;
}

function scheduleAutoAdvance() {
  if (!state.current || state.executing) {
    clearAutoTimer();
    return;
  }
  const status = state.current.status;
  const canAutoExecute = ["skill_selection", "pending", "failed"].includes(status);
  const canAutoAccept = status === "waiting_feedback";
  if (!canAutoExecute && !canAutoAccept) {
    clearAutoTimer();
    return;
  }
  const key = `${state.detail.task.id}:${state.current.id}:${canAutoExecute ? "execute" : "accept"}`;
  if (state.autoTimerKey === key && state.autoTimer) return;
  clearAutoTimer();
  state.autoTimerKey = key;
  setFeedbackStatus(canAutoExecute
    ? `${Math.round(AUTO_EXECUTE_DELAY_MS / 1000)} 秒未选择将自动使用 Top-1 skill 执行`
    : `${Math.round(AUTO_ACCEPT_DELAY_MS / 1000)} 秒未反馈将自动 Accept 进入下一步`);
  state.autoTimer = window.setTimeout(async () => {
    const stillCurrent = state.current?.id === key.split(":")[1];
    if (!stillCurrent || state.executing) return;
    if (canAutoExecute && ["skill_selection", "pending", "failed"].includes(state.current.status)) {
      state.selectedSkillId = state.current.selected_skill_id || state.current.candidate_skill_ids?.[0] || NO_SKILL_ID;
      await executeCurrent({ feedbackStatus: "已自动使用 Top-1 skill 执行" });
    } else if (canAutoAccept && state.current.status === "waiting_feedback") {
      await submitFeedback(true);
    }
  }, canAutoExecute ? AUTO_EXECUTE_DELAY_MS : AUTO_ACCEPT_DELAY_MS);
}

function clearAutoTimer() {
  if (state.autoTimer) window.clearTimeout(state.autoTimer);
  state.autoTimer = null;
  state.autoTimerKey = "";
}

async function submitFinalEvaluation(accepted) {
  clearAutoTimer();
  const comment = $("feedbackText").value.trim();
  setFeedbackStatus(accepted ? "提交最终通过中..." : "提交最终不通过，准备从头重跑...");
  const result = await api(`/api/tasks/${state.detail.task.id}/final-evaluation`, {
    method: "POST",
    body: JSON.stringify({
      accepted,
      useful: accepted ? "yes" : "no",
      goal_match: accepted ? "yes" : "no",
      improve_next_time: accepted ? "" : comment,
      most_helpful: accepted ? "Skill loop lab result" : "",
      unnecessary_or_wrong: accepted ? "" : comment,
    }),
  }).catch(showError);
  if (!result) return;
  $("feedbackText").value = "";
  state.detail = result.detail || await api(`/api/tasks/${state.detail.task.id}`);
  rememberTask();
  render();
  setFeedbackStatus(accepted ? "最终评价已通过，任务结束。" : "最终评价未通过，已从 Subtask 1 重新开始。");
}

function setStatus(value) {
  $("status").textContent = value;
}

function showError(error) {
  setStatus(`error: ${error.message || error}`);
  return null;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

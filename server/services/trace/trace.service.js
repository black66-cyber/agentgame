import { createFeedback } from "../../models/feedback.model.js";
import { createSkillUpgradeEvent } from "../../models/skill-upgrade-event.model.js";
import { nowIso } from "../../utils/ids.js";
import { valueGateMecScoringPrompt } from "../../prompts/index.js";
import { inferEnhancementTagsFromFeedback, NO_SKILL_ID } from "../runtime/recommend.service.js";
import { checkpointPatch } from "./checkpoint.service.js";

export class TraceService {
  constructor({ repo, recommendService, valueGate = {}, llmAdapter = null, auditLog = null }) {
    this.repo = repo;
    this.recommendService = recommendService;
    this.llmAdapter = llmAdapter;
    this.auditLog = auditLog;
    this.valueGate = {
      alpha: valueGate.alpha ?? 0.6,
      beta: valueGate.beta ?? 0.25,
      gamma: valueGate.gamma ?? 0.15,
      delta: valueGate.delta ?? 0.2,
    };
  }

  async submitFeedback(subtaskId, payload) {
    const subtask = this.require("subtasks", subtaskId);
    const executionId = subtask.execution_id;
    const checkpointStatus = payload.checkpoint_status || "ready";
    const checkpointReasons = payload.checkpoint_reasons || [];
    const classification = classifyFeedback(payload.rating, payload.reasons || [], payload.comment || "", checkpointStatus, checkpointReasons);
    const direction = buildEvolutionDirection(payload.rating, payload.reasons || [], checkpointStatus, payload.refinement_instructions || "");
    const accepted = checkpointStatus === "ready" && payload.rating !== "bad";
    const repairRound = this.repo.allBy("feedback", "subtask_id", subtaskId).filter((item) => !item.accepted).length;
    const execution = executionId ? this.repo.get("executions", executionId) : null;
    const traces = executionId ? this.repo.allBy("traces", "execution_id", executionId) : [];
    const selectedRecommendation = this.selectedRecommendation(subtask);
    const valueGate = await estimateValueGate({
      accepted,
      rating: payload.rating || "normal",
      subtask,
      execution,
      traces,
      repairRound,
      skillValue: selectedRecommendation?.skill_value || null,
      selectedSkill: selectedRecommendation || (subtask.selected_skill_id ? this.repo.get("skills", subtask.selected_skill_id) : null),
      output: subtask.user_answer || subtask.result || execution?.result || "",
      feedbackText: payload.comment || payload.refinement_instructions || classification,
      classification,
      weights: this.valueGate,
      llmAdapter: this.llmAdapter,
    });
    const feedback = createFeedback({
      taskId: subtask.task_id,
      subtaskId,
      executionId,
      rating: payload.rating || "normal",
      reasons: payload.reasons || [],
      comment: payload.comment || "",
      source: payload.source || "user",
      isExplicit: payload.is_explicit ?? true,
      checkpointStatus,
      checkpointReasons,
      refinementInstructions: payload.refinement_instructions || "",
      classification,
      evolutionDirection: direction,
      accepted,
      repairRound,
      valueGate,
    });
    this.repo.upsert("feedback", feedback);
    const tags = buildEnhancementTags(payload.rating || "normal", payload.reasons || [], payload.comment || payload.refinement_instructions || "", traces);
    const skillUpdate = await this.evolveSkill(subtask, feedback, tags, valueGate);
    const skillUpgrade = this.recordSkillUpgrade(subtask, feedback, skillUpdate, direction);
    const seedPromotion = this.promoteAcceptedSkill({ subtask, feedback, skillUpdate, valueGate });
    const checkpoint = checkpointPatch({
      checkpointStatus,
      checkpointReasons,
      refinementInstructions: payload.refinement_instructions || "",
      feedbackId: feedback.id,
    });
    const nextSkillId = skillIdForNextExecution(subtask, feedback, skillUpdate);
    const statusPatch = checkpointStatus === "ready"
      ? { status: "completed" }
      : {
        status: "skill_selection",
        selected_skill_id: nextSkillId || null,
        candidate_skill_ids: nextCandidateSkillIds(subtask.candidate_skill_ids || [], nextSkillId),
      };
    const updatedSubtask = this.repo.update("subtasks", subtaskId, {
      ...statusPatch,
      checkpoint,
      enhancement_tags: tags,
      updated_at: nowIso(),
    });
    this.auditLog?.record("skill_evolution", {
      task_id: subtask.task_id,
      subtask_id: subtaskId,
      execution_id: executionId,
      feedback_id: feedback.id,
      selected_skill_id: subtask.selected_skill_id || null,
      accepted: feedback.accepted,
      classification,
      evolution_direction: direction,
      enhancement_tags: tags,
      value_gate: valueGate,
      skill_update: skillUpdate,
      skill_upgrade_id: skillUpgrade?.id || null,
      seed_promotion: seedPromotion,
    });
    return { feedback, classification, evolution_direction: direction, skill_update: skillUpdate, skill_upgrade: skillUpgrade, seed_promotion: seedPromotion, subtask: updatedSubtask };
  }

  promoteAcceptedSkill({ subtask, feedback, skillUpdate, valueGate }) {
    if (!feedback.accepted) return null;
    if (!(Number(valueGate.V) > Number(this.valueGate.delta))) return null;
    const skillId = skillUpdate.new_skill_id || skillUpdate.skill_id || subtask.selected_skill_id;
    if (!skillId || skillId === NO_SKILL_ID) return null;
    return this.recommendService.promoteSkillToSeed({
      skillId,
      taskId: subtask.task_id,
      subtaskId: subtask.id,
      feedbackId: feedback.id,
      valueGate,
      threshold: this.valueGate.delta,
    });
  }

  selectedRecommendation(subtask) {
    const recommendations = this.recommendService.recommend(subtask.goal, { taskId: subtask.task_id });
    if (subtask.selected_skill_id) return recommendations.find((skill) => skill.id === subtask.selected_skill_id) || null;
    return recommendations.find((skill) => skill.is_no_skill) || null;
  }

  async evolveSkill(subtask, feedback, enhancementTags, valueGate) {
    const execution = subtask.execution_id ? this.repo.get("executions", subtask.execution_id) : null;
    const traces = subtask.execution_id ? this.repo.allBy("traces", "execution_id", subtask.execution_id) : [];
    const traceSummary = traces.slice(-4).map((trace) => trace.action).join(" / ") || "本轮无可用 trace。";
    const beforeSkill = subtask.selected_skill_id ? this.repo.get("skills", subtask.selected_skill_id) : null;
    let updatedSkill = this.recommendService.updateSkillStats(subtask.selected_skill_id, { accepted: feedback.accepted, execution });

    if (!subtask.selected_skill_id) {
      return this.recommendService.createSkillFromTrace({
        taskId: subtask.task_id,
        subtaskId: subtask.id,
        goal: subtask.goal,
        traceSummary,
        output: subtask.user_answer || subtask.result || execution?.result || "",
        feedbackSummary: feedback.comment || feedback.refinement_instructions || feedback.classification,
        accepted: feedback.accepted,
        valueGate,
        enhancementTags,
      });
    }
    if (!feedback.accepted) {
      return this.recommendService.optimizeCachedSkill({
        taskId: subtask.task_id,
        skillId: subtask.selected_skill_id,
        feedbackSummary: feedback.classification,
        enhancementTags,
        repairState: {
          q_t: subtask.goal,
          s_t: subtask.selected_skill_id,
          o_t: subtask.user_answer || subtask.result || execution?.result || "",
          tau_t: traceSummary,
          f_t: feedback.comment || feedback.classification,
          r_t: feedback.repair_round,
          valueGate,
        },
      });
    }
    updatedSkill = this.recommendService.finalizeAcceptedSkill({
      taskId: subtask.task_id,
      skillId: subtask.selected_skill_id,
      feedbackId: feedback.id,
    }) || updatedSkill;
    return {
      mode: "skill_metrics_update",
      skill_id: subtask.selected_skill_id,
      enhancement_tags: enhancementTags,
      before_summary: summarizeSkillMetrics(beforeSkill),
      after_summary: summarizeSkillMetrics(updatedSkill || beforeSkill),
      value_gate: valueGate,
      reason: "User accepted this skill output; retain current skill and update usage metrics.",
      upgrade_details: buildMetricsUpgradeDetails(beforeSkill, updatedSkill || beforeSkill, valueGate),
    };
  }

  recordSkillUpgrade(subtask, feedback, skillUpdate, reason) {
    if (!["skill_optimize", "trace_to_skill", "trace_to_skill_create", "trace_to_skill_draft"].includes(skillUpdate.mode)) return null;
    const event = createSkillUpgradeEvent({
      taskId: subtask.task_id,
      subtaskId: subtask.id,
      feedbackId: feedback.id,
      skillId: skillUpdate.new_skill_id || skillUpdate.skill_id,
      mode: skillUpdate.mode,
      beforeSummary: skillUpdate.before_summary || "",
      afterSummary: skillUpdate.after_summary || "",
      enhancementTags: skillUpdate.enhancement_tags || [],
      upgradeDetails: skillUpdate.upgrade_details || null,
      reason: skillUpdate.reason || reason,
      sourceFeedback: {
        feedback_id: feedback.id,
        rating: feedback.rating,
        reasons: feedback.reasons,
        accepted: feedback.accepted,
        value_gate: feedback.value_gate,
        checkpoint_status: feedback.checkpoint_status,
        checkpoint_reasons: feedback.checkpoint_reasons,
        comment: feedback.comment,
        refinement_instructions: feedback.refinement_instructions,
      },
    });
    return this.repo.upsert("skill_upgrade_events", event);
  }

  require(collection, id) {
    const item = this.repo.get(collection, id);
    if (!item) throw new Error(`${collection}:${id} not found`);
    return item;
  }
}

function classifyFeedback(rating, reasons, comment, checkpointStatus, checkpointReasons) {
  if (checkpointStatus !== "ready") return `checkpoint_not_ready:${checkpointReasons.join(",") || "unspecified"}`;
  if (rating === "good") return "positive_trace_pattern";
  if (rating === "normal") return "neutral_preference_signal";
  if (reasons.length) return `negative_feedback:${reasons.join(",")}`;
  if (comment) return "negative_feedback:free_text";
  return "negative_feedback:unspecified";
}

function buildEvolutionDirection(rating, reasons, checkpointStatus, refinementInstructions) {
  if (checkpointStatus !== "ready") return `暂停进入下一步，按用户 refinement instructions 重新调整当前子任务：${refinementInstructions || "未填写"}。`;
  if (rating === "good") return "保留本轮有效 trace，并尝试提取可复用 skill patch。";
  if (rating === "normal") return "记录用户偏好，后续推荐时降低不确定性。";
  return `优化当前 cache skill，优先修复：${reasons.join(", ") || "用户不满意但未选择原因"}。`;
}

function buildEnhancementTags(rating, reasons, comment = "", traces = []) {
  const feedbackTags = inferEnhancementTagsFromFeedback(comment);
  if (rating === "bad" && feedbackTags.length) return feedbackTags.slice(0, 3);
  if (rating === "good") return explicitPositiveEnhancementTags(comment, traces);
  if (rating === "normal") return explicitPositiveEnhancementTags(comment, traces).slice(0, 2);
  if (rating === "bad" && isConcreteComment(comment)) return [`具体反馈约束：将「${comment.trim().slice(0, 80)}」加入本轮 skill 执行规则`];
  return [];
}

function explicitPositiveEnhancementTags(comment, traces = []) {
  const text = String(comment || "").trim();
  if (!text) return [];
  const tags = [];
  if (hasAny(text, ["结构", "清晰", "条理", "大纲", "分段"])) tags.push(`输出结构增强：用户明确认可结构/条理，反馈为「${text.slice(0, 60)}」`);
  if (hasAny(text, ["详细", "完整", "周密", "具体", "可执行"])) tags.push(`细节完整度增强：用户明确认可详细度，反馈为「${text.slice(0, 60)}」`);
  if (hasAny(text, ["风格", "语气", "简洁", "好读", "适合"])) tags.push(`用户偏好对齐增强：用户明确认可表达风格，反馈为「${text.slice(0, 60)}」`);
  if (hasAny(text, ["准确", "符合", "目标", "对"])) tags.push(`目标匹配增强：用户明确认可结果符合目标，反馈为「${text.slice(0, 60)}」`);
  if (!tags.length && traces.length) tags.push(`正向 trace 保留：用户给出正向反馈「${text.slice(0, 60)}」，保留本轮可复用执行轨迹`);
  return tags.slice(0, 3);
}

function hasAny(text, keywords) {
  const source = String(text || "").toLowerCase();
  return keywords.some((keyword) => source.includes(String(keyword).toLowerCase()));
}
function isConcreteComment(comment) {
  const text = String(comment || "").trim();
  return Boolean(text) && !/^(checkpoint_|negative_feedback|positive_trace|neutral_preference_signal)/.test(text);
}

async function estimateValueGate({ accepted, rating, subtask, execution, traces = [], repairRound, skillValue = null, selectedSkill = null, output = "", feedbackText = "", classification = "", weights = {}, llmAdapter = null }) {
  const alpha = weights.alpha ?? 0.6;
  const beta = weights.beta ?? 0.25;
  const gamma = weights.gamma ?? 0.15;
  const threshold = weights.delta ?? 0.2;
  const runtime = runtimeSeconds(execution?.started_at, execution?.ended_at);
  const toolCalls = estimateToolCalls(traces);
  const fallback = fallbackValueScores({ accepted, rating, runtime, toolCalls, repairRound, skillValue, feedbackText });
  const llmScore = await scoreValueGateWithLlm({
    llmAdapter,
    subtask,
    selectedSkill,
    output,
    traces,
    runtime,
    toolCalls,
    repairRound,
    feedbackText,
    classification,
    fallback,
  });
  const quality = clampScore(llmScore.M);
  const efficiency = clampScore(llmScore.E);
  const cost = clampScore(llmScore.C);
  const phi = Math.round((alpha * quality + beta * efficiency - gamma * cost) * 1000) / 1000;
  const value = accepted ? phi : 0;
  return {
    formula: `V = y * Phi, Phi = ${alpha}*M + ${beta}*E - ${gamma}*C`,
    y: accepted ? 1 : 0,
    M: quality,
    E: Math.round(efficiency * 1000) / 1000,
    C: cost,
    runtime_seconds: runtime,
    estimated_tool_calls: toolCalls,
    Phi: phi,
    V: value,
    delta: threshold,
    pass: value >= threshold,
    scoring: {
      llm_used: llmScore.llm_used,
      provider: llmScore.provider,
      model: llmScore.model,
      error: llmScore.error || null,
      rationale: llmScore.rationale,
      fallback_used: !llmScore.llm_used,
    },
  };
}

async function scoreValueGateWithLlm({ llmAdapter, subtask, selectedSkill, output, traces, runtime, toolCalls, repairRound, feedbackText, classification, fallback }) {
  const fallbackPayload = {
    ...fallback,
    llm_used: false,
    provider: "local",
    model: "heuristic_fallback",
    rationale: fallback.rationale,
  };
  if (!llmAdapter) return fallbackPayload;
  const result = await llmAdapter.generateJson({
    purpose: "value_gate_mec_scoring",
    system: valueGateMecScoringPrompt,
    input: {
      subtask_goal: subtask?.goal,
      selected_skill: selectedSkill ? {
        id: selectedSkill.id,
        name: selectedSkill.name,
        description: selectedSkill.description,
        tags: selectedSkill.tags,
      } : null,
      output_preview: String(output || "").slice(0, 2000),
      trace_actions: traces.map((trace) => trace.action).slice(-8),
      runtime_seconds: runtime,
      estimated_tool_calls: toolCalls,
      repair_round: repairRound,
      feedback_text: feedbackText,
      feedback_classification: classification,
      fallback_scores: fallback,
    },
    fallback: fallbackPayload,
  });
  const data = result.data || fallbackPayload;
  return {
    M: data.M ?? fallback.M,
    E: data.E ?? fallback.E,
    C: data.C ?? fallback.C,
    rationale: {
      M: data.rationale?.M || fallback.rationale.M,
      E: data.rationale?.E || fallback.rationale.E,
      C: data.rationale?.C || fallback.rationale.C,
    },
    llm_used: Boolean(result.used_llm),
    provider: result.provider,
    model: result.model,
    error: result.error || null,
  };
}

function fallbackValueScores({ accepted, rating, runtime, toolCalls, repairRound, skillValue, feedbackText }) {
  const M = Number(skillValue?.M ?? (rating === "good" ? 0.9 : rating === "normal" ? 0.72 : 0.38));
  const runtimeEfficiency = runtime == null ? 0.68 : Math.max(0.2, Math.min(1, 1 - runtime / 45));
  const E = Math.max(0.2, Math.min(1, runtimeEfficiency - Math.min(0.25, toolCalls * 0.04)));
  const feedbackSeverity = feedbackText ? Math.min(0.25, String(feedbackText).length / 400) : 0;
  const C = Math.min(1, 0.08 + repairRound * 0.18 + (accepted ? 0 : 0.22) + feedbackSeverity);
  return {
    M: clampScore(M),
    E: clampScore(E),
    C: clampScore(C),
    rationale: {
      M: "Fallback：根据 skill 推荐匹配度与用户评分估算任务匹配度。",
      E: "Fallback：根据运行耗时和工具调用次数估算执行效率。",
      C: "Fallback：根据修复轮数、是否 reject 和反馈长度估算修复成本，设置最小在线成本 0.08。",
    },
  };
}

function clampScore(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value ?? 0))) * 1000) / 1000;
}

function estimateToolCalls(traces) {
  return traces.filter((trace) => {
    const text = `${trace.action || ""} ${JSON.stringify(trace.payload || {})}`.toLowerCase();
    return text.includes("tool") || text.includes("api") || text.includes("调用") || text.includes("openclaw agent");
  }).length;
}

function summarizeSkillMetrics(skill) {
  if (!skill) return "无已选 skill。";
  return [
    `${skill.name || skill.id}`,
    `usage=${skill.usage_count || 0}`,
    `success_rate=${skill.success_rate || 0}%`,
    `stability=${skill.stability || 0}%`,
    `avg_runtime=${skill.avg_runtime || 0}s`,
  ].join(" · ");
}

function buildMetricsUpgradeDetails(beforeSkill, afterSkill, valueGate) {
  if (!beforeSkill || !afterSkill) {
    return {
      summary: "本轮没有可更新的 skill 指标。",
      upgrade_type: "METRICS / 指标记录",
      changed_items: [],
      affected_sections: ["Skill Metrics"],
      value_gate: valueGate,
    };
  }
  const metricChanges = [
    metricChange("usage_count", beforeSkill.usage_count || 0, afterSkill.usage_count || 0, "记录该 skill 又被使用了一次。"),
    metricChange("success_rate", `${beforeSkill.success_rate || 0}%`, `${afterSkill.success_rate || 0}%`, "用户 Accept，本轮计入成功样本。"),
    metricChange("stability", `${beforeSkill.stability || 0}%`, `${afterSkill.stability || 0}%`, "根据成功率和平均运行时间重新估算稳定性。"),
    metricChange("avg_runtime", `${beforeSkill.avg_runtime || 0}s`, `${afterSkill.avg_runtime || 0}s`, "把本轮执行耗时计入平均运行时间。"),
  ];
  return {
    summary: `用户接受结果，保留 skill 内容，并更新 ${metricChanges.length} 个健康指标。`,
    upgrade_type: "METRICS / 指标更新",
    changed_items: metricChanges,
    added_rules: [],
    output_contract_changes: [],
    affected_sections: ["usage_count", "success_rate", "stability", "avg_runtime"],
    value_gate: valueGate,
  };
}

function metricChange(area, before, after, why) {
  return { area, before: String(before), after: String(after), why };
}

function skillIdForNextExecution(subtask, feedback, skillUpdate) {
  if (feedback.accepted) return subtask.selected_skill_id || null;
  const next = skillUpdate?.new_skill_id || skillUpdate?.skill_id || subtask.selected_skill_id || null;
  if (!next || next === NO_SKILL_ID) return null;
  return next;
}

function nextCandidateSkillIds(candidateSkillIds, nextSkillId) {
  if (!nextSkillId) return candidateSkillIds;
  return [nextSkillId, ...candidateSkillIds.filter((skillId) => skillId !== nextSkillId)];
}

function runtimeSeconds(startedAt, endedAt) {
  if (!startedAt || !endedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, (end - start) / 1000);
}



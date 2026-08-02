import { createFeedback } from "../../models/feedback.model.js";
import { createSkillUpgradeEvent } from "../../models/skill-upgrade-event.model.js";
import { nowIso } from "../../utils/ids.js";
import { inferEnhancementTagsFromFeedback, NO_SKILL_ID } from "../runtime/recommend.service.js";
import { checkpointPatch } from "./checkpoint.service.js";
import { OnlineSkillEvolutionService } from "./online-skill-evolution.service.js";
import { computeSkillExecutionValue } from "./skill-value-gate.service.js";

export class TraceService {
  constructor({ repo, recommendService, valueGate = {}, llmAdapter = null, evolutionEnabled = true, onlineEvolution = null }) {
    this.repo = repo;
    this.recommendService = recommendService;
    this.llmAdapter = llmAdapter;
    this.evolutionEnabled = evolutionEnabled;
    this.valueGate = {
      lambda: valueGate.lambda ?? 0.7,
      epsilonPatch: valueGate.epsilonPatch ?? valueGate.epsilonPhi ?? valueGate.epsilon_phi ?? 0.02,
      delta: valueGate.delta ?? 0.2,
    };
    this.onlineEvolution = onlineEvolution || new OnlineSkillEvolutionService({
      repo,
      recommendService,
      llmAdapter,
      valueGate: this.valueGate,
    });
  }

  async submitFeedback(subtaskId, payload) {
    const subtask = this.require("subtasks", subtaskId);
    const executionId = subtask.execution_id;
    const checkpointStatus = payload.checkpoint_status || "ready";
    const checkpointReasons = payload.checkpoint_reasons || [];
    const classification = classifyFeedback(payload.rating, payload.reasons || [], payload.comment || "", checkpointStatus, checkpointReasons);
    const direction = buildEvolutionDirection(payload.rating, payload.reasons || [], checkpointStatus, payload.refinement_instructions || "");
    const accepted = payload.accepted ?? (checkpointStatus === "ready" && payload.rating !== "bad");
    const evolutionApplied = this.evolutionEnabled && !payload.evaluation_only;
    const repairRound = this.repo.allBy("feedback", "subtask_id", subtaskId).filter((item) => !item.accepted).length;
    const execution = executionId ? this.repo.get("executions", executionId) : null;
    const traces = executionId ? this.repo.allBy("traces", "execution_id", executionId) : [];
    const feedbackType = classifyFeedbackType({ accepted, text: payload.comment || payload.refinement_instructions || "", traces });
    const preferenceSlot = inferPreferenceSlot({ feedbackType, goal: subtask.goal, text: payload.comment || payload.refinement_instructions || "" });
    const selectedRecommendation = this.selectedRecommendation(subtask);
    const selectedSkill = selectedRecommendation || (subtask.selected_skill_id ? this.repo.get("skills", subtask.selected_skill_id) : null);
    const valueGate = await estimateValueGate({
      accepted,
      rating: payload.rating || "normal",
      subtask,
      execution,
      traces,
      repairRound,
      skillValue: selectedRecommendation?.skill_value || null,
      selectedSkill,
      output: subtask.user_answer || subtask.result || execution?.result || "",
      feedbackText: payload.comment || payload.refinement_instructions || classification,
      classification,
      graderScore: payload.grader_score ?? payload.persona_decision?.grader_score ?? null,
      weights: this.valueGate,
      llmAdapter: this.llmAdapter,
    });
    const feedbackText = payload.comment || payload.refinement_instructions || classification;
    const traceAnalysis = await this.onlineEvolution.analyzeTrace({
      subtask,
      selectedSkill,
      execution,
      traces,
      output: subtask.user_answer || subtask.result || execution?.result || "",
      feedbackText,
      accepted,
      feedbackType,
      valueGate,
    });
    const feedbackPlan = this.onlineEvolution.planFeedbackProcessing({
      feedbackType,
      subtask,
      selectedSkill,
      feedbackText,
      traces,
      output: subtask.user_answer || subtask.result || execution?.result || "",
    });
    const valueComparison = this.onlineEvolution.compareResults({
      beforeValueGate: selectedSkill?.algorithm_metadata?.last_value_gate || null,
      afterValueGate: valueGate,
      beforeLabel: "k",
      afterLabel: "k+1",
    });
    const failureAnalysis = valueComparison.regressed || !accepted
      ? await this.onlineEvolution.analyzeFailure({
        valueComparison,
        userAccepted: accepted,
        traceAnalysis,
        candidateGate: selectedSkill?.algorithm_metadata?.candidate_gate || null,
        feedbackText,
        selectedSkill,
      })
      : null;
    const evolutionContext = {
      algorithm: "online_skill_adaptive_repair_v1",
      trace_analysis: traceAnalysis,
      feedback_plan: feedbackPlan,
      value_comparison: valueComparison,
      failure_analysis: failureAnalysis,
      prompt_refs: [
        traceAnalysis.prompt_ref,
        feedbackPlan.prompt_ref,
        valueComparison.prompt_ref,
        failureAnalysis?.prompt_ref,
      ].filter(Boolean),
    };
    const feedback = createFeedback({
      taskId: subtask.task_id,
      subtaskId,
      executionId,
      selectedSkillId: subtask.selected_skill_id || null,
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
      evaluationOnly: Boolean(payload.evaluation_only),
      evolutionApplied,
      satisfactionScore: payload.satisfaction_score ?? null,
      graderScore: payload.grader_score ?? null,
      personaDecision: payload.persona_decision ?? null,
      feedbackType,
      preferenceSlot,
      evolutionContext,
    });
    this.repo.upsert("feedback", feedback);
    const tags = buildEnhancementTags(payload.rating || "normal", payload.reasons || [], payload.comment || payload.refinement_instructions || "", traces);
    const skillUpdate = evolutionApplied
      ? await this.evolveSkill(subtask, feedback, tags, valueGate, traceAnalysis)
      : skippedEvolution(subtask, payload.evaluation_only ? "evaluation_only" : "evolution_disabled");
    const skillUpgrade = this.recordSkillUpgrade(subtask, feedback, skillUpdate, direction);
    const seedPromotion = evolutionApplied
      ? this.promoteAcceptedSkill({ subtask, feedback, skillUpdate, valueGate, traceAnalysis })
      : null;
    const checkpoint = checkpointPatch({
      checkpointStatus,
      checkpointReasons,
      refinementInstructions: payload.refinement_instructions || "",
      feedbackId: feedback.id,
    });
    const nextSkillId = skillIdForNextExecution(subtask, feedback, skillUpdate);
    const statusPatch = accepted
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
    return {
      feedback,
      classification,
      evolution_direction: direction,
      evolution_applied: evolutionApplied,
      skill_update: skillUpdate,
      skill_upgrade: skillUpgrade,
      seed_promotion: seedPromotion,
      subtask: updatedSubtask,
    };
  }

  promoteAcceptedSkill({ subtask, feedback, skillUpdate, valueGate, traceAnalysis = null }) {
    if (!feedback.accepted) return null;
    if (skillUpdate.mode === "skill_candidate_rejected_after_execution") return null;
    if (!isAcceptedTraceValuable(traceAnalysis)) {
      return {
        promoted: false,
        reason: "Trace Analyzer 判断该 accepted trace 没有足够可迁移片段，因此不进入 skill pool。",
        trace_analysis: traceAnalysis,
        value_gate: valueGate,
      };
    }
    const skillId = skillUpdate.committed_skill_id || skillUpdate.new_skill_id || skillUpdate.skill_id || subtask.selected_skill_id;
    if (!skillId || skillId === NO_SKILL_ID) return null;
    return this.recommendService.promoteSkillToSeed({
      skillId,
      taskId: subtask.task_id,
      subtaskId: subtask.id,
      feedbackId: feedback.id,
      valueGate,
      threshold: "trace_analyzer",
    });
  }

  selectedRecommendation(subtask) {
    const recommendations = this.recommendService.recommend(subtask.goal, { taskId: subtask.task_id });
    if (subtask.selected_skill_id) {
      return recommendations.find((skill) => skill.id === subtask.selected_skill_id)
        || this.repo.get("skills", subtask.selected_skill_id)
        || null;
    }
    return recommendations.find((skill) => skill.is_no_skill) || null;
  }

  async evolveSkill(subtask, feedback, enhancementTags, valueGate, traceAnalysis = null) {
    const execution = subtask.execution_id ? this.repo.get("executions", subtask.execution_id) : null;
    const traces = subtask.execution_id ? this.repo.allBy("traces", "execution_id", subtask.execution_id) : [];
    const traceSummary = traces.slice(-4).map((trace) => trace.action).join(" / ") || "本轮无可用 trace。";
    const beforeSkill = subtask.selected_skill_id ? this.repo.get("skills", subtask.selected_skill_id) : null;
    let updatedSkill = this.recommendService.updateSkillStats(subtask.selected_skill_id, { accepted: feedback.accepted, execution, valueGate });

    if (feedback.accepted && !isAcceptedTraceValuable(traceAnalysis)) {
      return {
        mode: "trace_analyzer_terminated",
        skill_id: updatedSkill?.id || subtask.selected_skill_id || null,
        enhancement_tags: enhancementTags,
        before_summary: summarizeSkillMetrics(beforeSkill),
        after_summary: summarizeSkillMetrics(updatedSkill || beforeSkill),
        value_gate: valueGate,
        trace_analysis: traceAnalysis,
        reason: "用户接受了结果，但 Trace Analyzer 未发现值得创建或补充到 skill 的可迁移片段。",
      };
    }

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
          subtask_id: subtask.id,
          feedback_type: feedback.feedback_type,
          preference_slot: feedback.preference_slot,
          valueGate,
        },
      });
    }
    updatedSkill = this.recommendService.finalizeAcceptedSkill({
      taskId: subtask.task_id,
      skillId: subtask.selected_skill_id,
      feedbackId: feedback.id,
      execution,
      valueGate,
    }) || updatedSkill;
    if (
      feedback.accepted
      && isAcceptedTraceValuable(traceAnalysis)
      && beforeSkill?.status !== "candidate"
    ) {
      updatedSkill = this.recommendService.distillAcceptedTraceIntoSkill({
        taskId: subtask.task_id,
        skillId: updatedSkill?.id || subtask.selected_skill_id,
        feedbackId: feedback.id,
        traceSummary,
        feedbackSummary: feedback.comment || feedback.refinement_instructions || feedback.classification,
        traceAnalysis,
        valueGate,
      }) || updatedSkill;
    }
    const candidateCommitRejected = beforeSkill?.status === "candidate" && updatedSkill?.commit_result?.committed === false;
    const acceptedTraceDistilled = feedback.accepted && isAcceptedTraceValuable(traceAnalysis) && beforeSkill?.status !== "candidate";
    return {
      mode: acceptedTraceDistilled
        ? "trace_to_skill"
        : candidateCommitRejected
        ? "skill_candidate_rejected_after_execution"
        : beforeSkill?.status === "candidate" ? "skill_candidate_committed" : "skill_metrics_update",
      skill_id: updatedSkill?.id || subtask.selected_skill_id,
      committed_skill_id: candidateCommitRejected ? null : updatedSkill?.id || subtask.selected_skill_id,
      candidate_skill_id: beforeSkill?.status === "candidate" ? beforeSkill.id : null,
      enhancement_tags: enhancementTags,
      before_summary: summarizeSkillMetrics(beforeSkill),
      after_summary: summarizeSkillMetrics(updatedSkill || beforeSkill),
      value_gate: valueGate,
      reason: candidateCommitRejected
        ? "User accepted the output, but the measured post-execution candidate patch check regressed; keep the stable Skill unchanged."
        : acceptedTraceDistilled
          ? "Trace Analyzer 判断 accepted trace 有可迁移价值，已将有价值片段补充到当前 Skill。"
        : "User accepted this skill output; retain current skill and update usage metrics.",
      upgrade_details: buildMetricsUpgradeDetails(beforeSkill, updatedSkill || beforeSkill, valueGate),
    };
  }

  recordSkillUpgrade(subtask, feedback, skillUpdate, reason) {
    if (!["skill_candidate_ready", "skill_candidate_rejected", "skill_candidate_rejected_after_execution", "skill_candidate_committed", "trace_to_skill", "trace_to_skill_create", "trace_to_skill_draft"].includes(skillUpdate.mode)) return null;
    const event = createSkillUpgradeEvent({
      taskId: subtask.task_id,
      subtaskId: subtask.id,
      feedbackId: feedback.id,
      skillId: skillUpdate.candidate_skill_id || skillUpdate.new_skill_id || skillUpdate.skill_id,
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

function skippedEvolution(subtask, reason) {
  return {
    mode: "evolution_skipped",
    skill_id: subtask.selected_skill_id || null,
    enhancement_tags: [],
    before_summary: "Skill evolution was intentionally skipped for this observation.",
    after_summary: "Skill content, version, and metrics were left unchanged.",
    reason,
  };
}

function isAcceptedTraceValuable(traceAnalysis = null) {
  if (!traceAnalysis?.valuable) return false;
  return ["create_skill", "distill_positive_pattern"].includes(traceAnalysis.trace_value_type);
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

function classifyFeedbackType({ accepted, text, traces = [] }) {
  const value = String(text || "").toLowerCase();
  if (accepted) return "approving_behavior";
  if (hasAny(value, ["api key", "apikey", "登录", "权限", "授权", "安装", "依赖", "配置", "连接", "文件缺失"])) {
    return "execution_precondition";
  }
  if (hasAny(value, ["换成", "改用", "不要按", "不要先", "先写", "另一种", "alternative", "instead"])) {
    return "selecting_alternative_strategy";
  }
  const traceText = traces.map((trace) => `${trace.action || ""} ${JSON.stringify(trace.payload || {})}`).join(" ").toLowerCase();
  if (hasAny(traceText, ["timeout", "failed", "error", "失败", "超时"])) return "correcting_execution_failure";
  return "correcting_mistake";
}

function inferPreferenceSlot({ feedbackType, goal, text }) {
  if (!["approving_behavior", "selecting_alternative_strategy"].includes(feedbackType)) return null;
  const value = String(text || "").trim();
  const stablePreference = feedbackType === "selecting_alternative_strategy"
    || hasAny(value, ["以后", "这类", "每次", "都要", "总是", "优先", "我的习惯"]);
  if (!stablePreference || !value) return null;
  const aspect = hasAny(value, ["格式", "结构", "json", "表格"]) ? "output_format"
    : hasAny(value, ["先", "顺序", "流程", "步骤"]) ? "workflow_order"
      : hasAny(value, ["工具", "方法", "策略", "改用", "换成"]) ? "strategy"
        : "user_preference";
  const conditionTokens = String(goal || "").toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fff]{2,}/g) || [];
  return {
    condition: `task_like:${conditionTokens.slice(0, 4).join("+") || "current_family"}`,
    aspect,
    value: value.slice(0, 240),
  };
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

function isConcreteComment(comment) {
  const text = String(comment || "").trim();
  return Boolean(text) && !/^(checkpoint_|negative_feedback|positive_trace|neutral_preference_signal)/.test(text);
}

function hasAny(text, keywords) {
  const value = String(text || "").toLowerCase();
  return keywords.some((keyword) => value.includes(String(keyword).toLowerCase()));
}

async function estimateValueGate({ accepted, rating, subtask, execution, traces = [], repairRound, skillValue = null, selectedSkill = null, output = "", feedbackText = "", classification = "", graderScore = null, weights = {}, llmAdapter = null }) {
  const alpha = Number(weights.alpha ?? 1);
  const epsilon = Number(weights.epsilon ?? weights.value_epsilon ?? 1e-6);
  const runtime = runtimeSeconds(execution?.started_at, execution?.ended_at);
  const toolCalls = estimateToolCalls(traces);
  const tokenCount = estimateTokenCost(traces);
  const quality = clampScore(Number(graderScore ?? skillValue?.Q ?? skillValue?.M ?? (rating === "good" ? 0.9 : rating === "normal" ? 0.72 : 0.38)));
  const baselineRuntime = Number(selectedSkill?.algorithm_metadata?.initial_runtime_seconds ?? selectedSkill?.algorithm_metadata?.base_runtime_seconds ?? selectedSkill?.avg_runtime ?? runtime ?? 0);
  const baselineTokenCount = Number(selectedSkill?.algorithm_metadata?.initial_token_count ?? selectedSkill?.algorithm_metadata?.base_token_count ?? tokenCount ?? 0);
  const value = computeSkillExecutionValue({
    quality,
    runtime: runtime ?? 0,
    tokenCost: tokenCount,
    baselineRuntime,
    baselineTokenCost: baselineTokenCount,
    alpha,
    epsilon,
  });
  return {
    ...value,
    y: accepted ? 1 : 0,
    accepted,
    Q: quality,
    quality_source: Number.isFinite(Number(graderScore)) ? "benchmark_or_grader" : "fallback_user_rating",
    runtime_seconds: runtime,
    token_count: tokenCount,
    estimated_tool_calls: toolCalls,
    pass: null,
    decision_rule: "Do not threshold V directly. Candidate skill updates pass only when post-execution DeltaV > 0; accepted traces are handled by Trace Analyzer.",
    scoring: {
      llm_used: false,
      provider: "result_quality_cost_value",
      model: null,
      error: null,
      rationale: {
        Q: "Task completion quality. Prefer benchmark/grader score; otherwise fallback to deterministic user-rating heuristic.",
        time: "Relative time cost term log((c_time(base)+epsilon)/(c_time(current)+epsilon)).",
        token: "Relative token cost term log((c_token(base)+epsilon)/(c_token(current)+epsilon)).",
        V: "alpha*Q plus relative time/token cost improvements.",
      },
      fallback_used: false,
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

function estimateTokenCost(traces = []) {
  return traces.reduce((total, trace) => total + tokenCountFromUsage(trace.payload?.usage || trace.usage || trace.payload), 0);
}

function tokenCountFromUsage(usage = {}) {
  if (!usage || typeof usage !== "object") return 0;
  const direct = firstFinite(
    usage.total,
    usage.total_tokens,
    usage.totalTokens,
    usage.tokens,
    usage.token_count,
    usage.tokenCount,
  );
  if (direct != null) return direct;
  const input = firstFinite(usage.input, usage.input_tokens, usage.prompt_tokens, usage.promptTokens) || 0;
  const output = firstFinite(usage.output, usage.output_tokens, usage.completion_tokens, usage.completionTokens) || 0;
  const reasoning = firstFinite(usage.reasoning, usage.reasoning_tokens, usage.reasoningTokens) || 0;
  return input + output + reasoning;
}

function firstFinite(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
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
  if (skillUpdate?.mode === "skill_candidate_rejected") return null;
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

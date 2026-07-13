import { evolutionFailureAnalysisPrompt } from "../../prompts/evolution-failure-analysis.prompt.js";
import { optimizeSkillPrompt } from "../../prompts/optimize-skill.prompt.js";
import { skillSafetyGeneralizationPrompt } from "../../prompts/skill-safety-generalization.prompt.js";
import { skillValueComparisonPrompt } from "../../prompts/skill-value-comparison.prompt.js";
import { traceAnalyzerPrompt } from "../../prompts/trace-analyzer.prompt.js";
import { NO_SKILL_ID } from "../runtime/recommend.service.js";
import { compareEvolutionValue } from "./skill-value-gate.service.js";

export class OnlineSkillEvolutionService {
  constructor({ repo = null, recommendService = null, llmAdapter = null, valueGate = {} } = {}) {
    this.repo = repo;
    this.recommendService = recommendService;
    this.llmAdapter = llmAdapter;
    this.valueGate = {
      delta: valueGate.delta ?? 0.2,
      epsilonPatch: valueGate.epsilonPatch ?? valueGate.epsilonPhi ?? valueGate.epsilon_phi ?? 0.02,
      lambda: valueGate.lambda ?? 0.7,
    };
  }

  async analyzeTrace({ subtask, selectedSkill = null, execution = null, traces = [], output = "", feedbackText = "", accepted = false, feedbackType = null, valueGate = null }) {
    const local = localTraceAnalysis({
      subtask,
      selectedSkill,
      execution,
      traces,
      output,
      feedbackText,
      accepted,
      feedbackType,
      valueGate,
    });
    const llm = await this.scoreWithLlm({
      purpose: "trace_analyzer",
      prompt: traceAnalyzerPrompt,
      input: {
        q_t: subtask?.goal || "",
        selected_skill: selectedSkill ? skillCard(selectedSkill) : null,
        output_preview: String(output || execution?.result || "").slice(0, 2000),
        trace_actions: traces.map((trace) => trace.action || "").slice(-12),
        feedback_text: feedbackText,
        accepted,
        feedback_type: feedbackType,
        value_gate: valueGate,
        local_decision: local,
      },
      fallback: local,
    });
    return {
      ...local,
      ...(llm.data || {}),
      prompt_ref: "server/prompts/trace-analyzer.prompt.js",
      llm_used: Boolean(llm.used_llm),
      llm_error: llm.error || null,
    };
  }

  planFeedbackProcessing({ feedbackType, subtask, selectedSkill = null, feedbackText = "", traces = [], output = "" }) {
    const branch = feedbackBranch(feedbackType);
    const traceText = traces.map((trace) => `${trace.action || ""} ${JSON.stringify(trace.payload || {})}`).join("\n");
    return {
      branch,
      prompt_ref: branch === "patch" ? "server/prompts/optimize-skill.prompt.js" : "server/prompts/trace-analyzer.prompt.js",
      q_t: subtask?.goal || "",
      s_t: selectedSkill?.id || NO_SKILL_ID,
      feedback_type: feedbackType,
      correcting_mistake: branch === "patch" && feedbackType !== "selecting_alternative_strategy"
        ? {
          target: locateLikelyErrorFragment({ feedbackText, traceText, output }),
          instruction: "After locating the likely mistaken fragment, generate only the minimal patch.",
        }
        : null,
      selecting_alternative_strategy: feedbackType === "selecting_alternative_strategy"
        ? {
          v_minus: inferOldStrategy({ selectedSkill, traceText, output }),
          v_plus: feedbackText || "The user selected an alternative strategy but did not provide explicit wording.",
          instruction: "Write the difference between the old and new strategy as a conditional preference rule.",
        }
        : null,
    };
  }

  buildPatchRequest({ subtask, selectedSkill = null, feedback = null, traceAnalysis = null, feedbackPlan = null, traces = [], output = "" }) {
    return {
      prompt_ref: "server/prompts/optimize-skill.prompt.js",
      prompt: optimizeSkillPrompt,
      patch_input: {
        q_t: subtask?.goal || "",
        s_t: selectedSkill ? skillCard(selectedSkill, { includeContent: true }) : null,
        o_t: output,
        tau_t: traces.map((trace) => trace.action || "").slice(-12),
        f_t: feedback?.comment || feedback?.refinement_instructions || feedback?.classification || "",
        feedback_type: feedback?.feedback_type || traceAnalysis?.feedback_type || null,
        preference_slot: feedback?.preference_slot || null,
        trace_analysis: traceAnalysis,
        feedback_plan: feedbackPlan,
      },
      allowed_operations: ["append", "insert_after", "replace", "delete"],
      default_operation: operationForFeedbackType(feedback?.feedback_type || traceAnalysis?.feedback_type),
    };
  }

  inspectCandidate({ stableSkill, candidateSkill, candidateGate = null }) {
    const diagnostics = candidateGate?.diagnostics || [];
    const blockingIssues = [
      ...(candidateGate?.schema?.valid === false ? [`schema_missing:${candidateGate.schema.missing.join(",")}`] : []),
      ...diagnostics.filter((item) => [
        "feedback_alignment_or_generalization_too_low",
        "skill_document_growth_too_large",
        "runtime_regression",
      ].includes(item) || item.startsWith("schema_missing")),
    ];
    return {
      prompt_ref: "server/prompts/skill-safety-generalization.prompt.js",
      prompt: skillSafetyGeneralizationPrompt,
      safe: !diagnostics.includes("unsafe_patch"),
      generalizable: !diagnostics.includes("feedback_alignment_or_generalization_too_low"),
      format_valid: candidateGate?.schema?.valid !== false,
      size_ok: !diagnostics.includes("skill_document_growth_too_large"),
      blocking_issues: blockingIssues,
      warnings: diagnostics.filter((item) => !blockingIssues.includes(item)),
      recommendation: blockingIssues.length ? "reject_candidate" : "accept_candidate",
      stable_skill_id: stableSkill?.id || null,
      candidate_skill_id: candidateSkill?.id || null,
      candidate_gate: candidateGate,
    };
  }

  compareResults({ beforeValueGate = null, afterValueGate = null, beforeLabel = "k", afterLabel = "k+1" } = {}) {
    return {
      ...compareEvolutionValue({ beforeValueGate, afterValueGate, beforeLabel, afterLabel }),
      prompt_ref: "server/prompts/skill-value-comparison.prompt.js",
      prompt: skillValueComparisonPrompt,
    };
  }

  async analyzeFailure({ valueComparison = null, userAccepted = false, traceAnalysis = null, candidateGate = null, feedbackText = "", selectedSkill = null, candidateSkill = null }) {
    const local = localFailureAnalysis({
      valueComparison,
      userAccepted,
      traceAnalysis,
      candidateGate,
      feedbackText,
      selectedSkill,
      candidateSkill,
    });
    const llm = await this.scoreWithLlm({
      purpose: "evolution_failure_analysis",
      prompt: evolutionFailureAnalysisPrompt,
      input: {
        value_comparison: valueComparison,
        user_accepted: userAccepted,
        trace_analysis: traceAnalysis,
        candidate_gate: candidateGate,
        feedback_text: feedbackText,
        selected_skill: selectedSkill ? skillCard(selectedSkill) : null,
        candidate_skill: candidateSkill ? skillCard(candidateSkill) : null,
        local_decision: local,
      },
      fallback: local,
    });
    return {
      ...local,
      ...(llm.data || {}),
      prompt_ref: "server/prompts/evolution-failure-analysis.prompt.js",
      llm_used: Boolean(llm.used_llm),
      llm_error: llm.error || null,
    };
  }

  async scoreWithLlm({ purpose, prompt, input, fallback }) {
    if (!this.llmAdapter?.generateJson) {
      return { used_llm: false, data: fallback, error: null };
    }
    try {
      return await this.llmAdapter.generateJson({
        purpose,
        system: prompt,
        input,
        fallback,
      });
    } catch (error) {
      return { used_llm: false, data: fallback, error: error.message };
    }
  }
}

function localTraceAnalysis({ selectedSkill, traces = [], feedbackText = "", accepted = false, feedbackType = null, valueGate = null }) {
  const noSkill = !selectedSkill || selectedSkill.id === NO_SKILL_ID || selectedSkill.origin === "no_skill_bootstrap";
  const traceActions = traces.map((trace) => trace.action || "").filter(Boolean);
  const traceText = traceActions.join("\n");
  const skillText = [selectedSkill?.name, selectedSkill?.description, selectedSkill?.content].filter(Boolean).join("\n");
  const hasReusableTrace = traceActions.length > 0 && traceActions.some((action) => !/error|failed|timeout|失败|超时/i.test(action));
  const hasGeneralizablePattern = hasReusableTrace || String(feedbackText || "").trim().length >= 8;
  const hasClearSignal = Boolean(accepted || feedbackText || Number(valueGate?.Q ?? 0) > 0 || Number(valueGate?.V ?? 0) > 0);
  const isSafeTrace = !/password|secret|token|credential|private key|sudo|rm -rf|unauthorized|bypass|exfiltrat/i.test(`${traceText}\n${feedbackText}`);
  const hasNewInformation = noSkill
    ? Boolean(hasReusableTrace || feedbackText)
    : Boolean(feedbackText || traceActions.some((action) => action && !skillText.includes(action.slice(0, 80))));
  const passesEligibility = hasGeneralizablePattern && hasClearSignal && isSafeTrace && hasNewInformation;
  const type = feedbackType || (accepted ? "approving_behavior" : "correcting_mistake");
  if (!passesEligibility) {
    return {
      valuable: false,
      trace_value_type: "terminate",
      feedback_type: type,
      evidence: [
        hasGeneralizablePattern ? null : "missing_generalizable_trace_pattern",
        hasClearSignal ? null : "missing_clear_success_failure_or_preference_signal",
        isSafeTrace ? null : "unsafe_or_unauthorized_trace_signal",
        hasNewInformation ? null : "trace_adds_no_new_skill_information",
      ].filter(Boolean),
      reason: "Trace skipped because it does not satisfy the hard eligibility gate for generalizability, safety, informativeness, and new information.",
    };
  }
  if (accepted && noSkill) {
    return {
      valuable: hasReusableTrace || Number(valueGate?.V ?? 0) > 0,
      trace_value_type: "create_skill",
      feedback_type: type,
      evidence: traceActions.slice(-3),
      reason: "The no-skill execution was accepted; if the trace contains reusable steps, enter Skill creation.",
    };
  }
  if (accepted) {
    return {
      valuable: Boolean(hasReusableTrace || feedbackText),
      trace_value_type: hasReusableTrace || feedbackText ? "distill_positive_pattern" : "terminate",
      feedback_type: type,
      evidence: [feedbackText, ...traceActions.slice(-3)].filter(Boolean),
      reason: hasReusableTrace || feedbackText ? "The user accepted the result and the trace/feedback contains a transferable pattern, so the existing Skill may be extended." : "The user accepted the result but provided no additional feedback; update metrics only.",
    };
  }
  return {
    valuable: type !== "execution_precondition",
    trace_value_type: type === "execution_precondition" ? "terminate" : "repair_existing_skill",
    feedback_type: type,
    evidence: [feedbackText, ...traceActions.slice(-2)].filter(Boolean),
    reason: type === "execution_precondition" ? "An external precondition failed; do not directly modify the Skill." : "The user did not accept the result; process feedback and generate a candidate patch.",
  };
}

function feedbackBranch(feedbackType) {
  if (feedbackType === "approving_behavior") return "trace_analyzer";
  if (feedbackType === "execution_precondition") return "terminate";
  return "patch";
}

function operationForFeedbackType(feedbackType) {
  if (feedbackType === "selecting_alternative_strategy") return "insert_after";
  if (feedbackType === "approving_behavior") return "append";
  return "replace";
}

function locateLikelyErrorFragment({ feedbackText = "", traceText = "", output = "" }) {
  const haystack = `${output}\n${traceText}`;
  const tokens = informativeTokens(feedbackText);
  const matched = tokens.filter((token) => haystack.toLowerCase().includes(token.toLowerCase())).slice(0, 8);
  return {
    matched_feedback_terms: matched,
    output_preview: String(output || "").slice(0, 500),
    trace_preview: String(traceText || "").slice(-500),
  };
}

function inferOldStrategy({ selectedSkill = null, traceText = "", output = "" }) {
  return [
    selectedSkill?.name && `skill:${selectedSkill.name}`,
    traceText && `trace:${String(traceText).slice(-240)}`,
    output && `output:${String(output).slice(0, 240)}`,
  ].filter(Boolean).join("\n") || "Could not reliably infer the old strategy from the trace.";
}

function localFailureAnalysis({ valueComparison, userAccepted, candidateGate, feedbackText }) {
  const diagnostics = candidateGate?.diagnostics || [];
  const deltaV = Number(valueComparison?.delta_v ?? 0);
  const failureType = diagnostics.includes("runtime_regression") ? "runtime_regression"
    : diagnostics.includes("skill_document_growth_too_large") ? "over_generalization"
      : diagnostics.includes("feedback_alignment_or_generalization_too_low") ? "under_specific_repair"
        : !userAccepted ? "user_preference_mismatch"
          : deltaV < 0 ? "bad_patch"
            : "grader_or_feedback_noise";
  return {
    failure_type: failureType,
    root_causes: [
      deltaV < 0 ? `DeltaV=${deltaV}; the candidate result value is lower than the previous round.` : null,
      !userAccepted ? "The user did not accept the candidate execution result." : null,
      ...diagnostics,
      feedbackText ? `source_feedback:${String(feedbackText).slice(0, 160)}` : null,
    ].filter(Boolean),
    next_action: failureType === "runtime_regression" ? "keep_stable_skill"
      : failureType === "user_preference_mismatch" ? "retry_patch"
        : failureType === "over_generalization" ? "retry_patch"
          : "keep_stable_skill",
    repair_hint: diagnostics.length ? `Prioritize: ${diagnostics[0]}` : "Keep the stable Skill and collect clearer feedback before repairing.",
  };
}

function skillCard(skill, { includeContent = false } = {}) {
  return {
    id: skill.id,
    name: skill.name,
    version: skill.version,
    status: skill.status,
    description: skill.description,
    tags: skill.tags || [],
    activation_condition: skill.activation_condition || "",
    algorithm_metadata: skill.algorithm_metadata || {},
    ...(includeContent ? { content: skill.content || "" } : {}),
  };
}

function informativeTokens(text) {
  const lowered = String(text || "").toLowerCase();
  return [...new Set([
    ...(lowered.match(/[a-z0-9_]{3,}/g) || []),
    ...(lowered.match(/[\u4e00-\u9fff]{2,}/g) || []),
  ])].slice(0, 24);
}

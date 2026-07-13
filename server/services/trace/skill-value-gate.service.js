import { scoreSkillAgainstTask } from "../runtime/skill-match.service.js";

export function evaluateSkillCandidate({
  goal,
  stableSkill,
  candidateSkill,
  feedbackText,
  baselineRuntime = null,
  candidateRuntime = null,
  minimumPatchScore = 0.45,
  epsilon = 0.02,
}) {
  const schema = validateSkillSchema(candidateSkill.content || "");
  const match = scoreSkillAgainstTask(goal, candidateSkill);
  const taskRelevance = clamp(match.m * match.problem_solving_ability);
  const diff = addedText(stableSkill.content || "", candidateSkill.content || "");
  const alignment = feedbackAlignment(diff, feedbackText);
  const generalization = generalizationScore(diff, goal);
  const runtimeEfficiency = executionEfficiency(baselineRuntime, candidateRuntime);
  const sizeCompactness = compactness(stableSkill.content || "", candidateSkill.content || "");
  const patchScore = schema.valid ? clamp(
    (0.3 * taskRelevance + 0.35 * alignment + 0.35 * generalization)
    * runtimeEfficiency
    * sizeCompactness,
  ) : 0;
  const baselinePatchScore = clamp(Number(
    stableSkill.algorithm_metadata?.last_candidate_patch_score
    ?? stableSkill.algorithm_metadata?.candidate_gate?.patch_score
    ?? 0,
  ));
  const deltaPatchScore = patchScore - baselinePatchScore;
  return {
    formula: "candidate_patch_score=(0.3*task_relevance+0.35*alignment+0.35*generalization)*runtime_efficiency*size_compactness",
    task_relevance: round(taskRelevance),
    alignment: round(alignment),
    generalization: round(generalization),
    runtime_efficiency: round(runtimeEfficiency),
    size_compactness: round(sizeCompactness),
    patch_score: round(patchScore),
    baseline_patch_score: round(baselinePatchScore),
    delta_patch_score: Math.round(deltaPatchScore * 1000) / 1000,
    minimum_patch_score: minimumPatchScore,
    epsilon,
    runtime_observed: Number(candidateRuntime) >= 0 && candidateRuntime !== null,
    pass: schema.valid && patchScore >= minimumPatchScore && deltaPatchScore > -epsilon,
    schema,
    match,
    diagnostics: candidateDiagnostics({ schema, taskRelevance, alignment, generalization, runtimeEfficiency, sizeCompactness, patchScore, deltaPatchScore, minimumPatchScore, epsilon }),
  };
}

export function computeSkillExecutionValue({
  quality,
  runtime,
  tokenCost,
  baselineRuntime,
  baselineTokenCost,
  alpha = 1,
  epsilon = 1e-6,
} = {}) {
  const Q = clamp(Number(quality ?? 0));
  const currentTime = nonNegative(runtime);
  const currentToken = nonNegative(tokenCost);
  const baseTime = nonNegative(baselineRuntime ?? currentTime);
  const baseToken = nonNegative(baselineTokenCost ?? currentToken);
  const timeTerm = Math.log((baseTime + epsilon) / (currentTime + epsilon));
  const tokenTerm = Math.log((baseToken + epsilon) / (currentToken + epsilon));
  const V = alpha * Q + timeTerm + tokenTerm;
  return {
    formula: "V_t^k=alpha*Q(tau_t^k)+log((c_time(tau_t^base)+epsilon)/(c_time(tau_t^k)+epsilon))+log((c_token(tau_t^base)+epsilon)/(c_token(tau_t^k)+epsilon))",
    alpha,
    epsilon,
    Q: roundOpen(Q),
    c_time_base: roundOpen(baseTime),
    c_time: roundOpen(currentTime),
    c_token_base: roundOpen(baseToken),
    c_token: roundOpen(currentToken),
    time_term: roundOpen(timeTerm),
    token_term: roundOpen(tokenTerm),
    V: roundOpen(V),
  };
}

export function valueFromGate(valueGate = {}) {
  return Number(valueGate?.V ?? 0);
}

export function compareEvolutionValue({ beforeValueGate = null, afterValueGate = null, beforeLabel = "k", afterLabel = "k+1" } = {}) {
  const beforeQ = Number(beforeValueGate?.Q ?? beforeValueGate?.quality ?? 0);
  const afterQ = Number(afterValueGate?.Q ?? afterValueGate?.quality ?? 0);
  const beforeTime = nonNegative(beforeValueGate?.c_time ?? beforeValueGate?.runtime_seconds ?? 0);
  const afterTime = nonNegative(afterValueGate?.c_time ?? afterValueGate?.runtime_seconds ?? 0);
  const beforeToken = nonNegative(beforeValueGate?.c_token ?? beforeValueGate?.token_count ?? 0);
  const afterToken = nonNegative(afterValueGate?.c_token ?? afterValueGate?.token_count ?? 0);
  const alpha = Number(afterValueGate?.alpha ?? beforeValueGate?.alpha ?? 1);
  const epsilon = Number(afterValueGate?.epsilon ?? beforeValueGate?.epsilon ?? 1e-6);
  const qualityDelta = alpha * (afterQ - beforeQ);
  const timeDelta = Math.log((beforeTime + epsilon) / (afterTime + epsilon));
  const tokenDelta = Math.log((beforeToken + epsilon) / (afterToken + epsilon));
  const deltaV = qualityDelta + timeDelta + tokenDelta;
  const beforeV = valueFromGate(beforeValueGate || {});
  const afterV = valueFromGate(afterValueGate || {});
  return {
    formula: "DeltaV(q_t,s_t^k)=alpha*[Q(tau_t^{k+1})-Q(tau_t^k)]+log((c_time(tau_t^k)+epsilon)/(c_time(tau_t^{k+1})+epsilon))+log((c_token(tau_t^k)+epsilon)/(c_token(tau_t^{k+1})+epsilon))",
    before_label: beforeLabel,
    after_label: afterLabel,
    alpha,
    epsilon,
    before_v: roundOpen(beforeV),
    after_v: roundOpen(afterV),
    before_q: roundOpen(beforeQ),
    after_q: roundOpen(afterQ),
    quality_delta: roundOpen(qualityDelta),
    time_delta: roundOpen(timeDelta),
    token_delta: roundOpen(tokenDelta),
    delta_v: roundOpen(deltaV),
    improved: deltaV > 0,
    regressed: deltaV < 0,
    unchanged: Math.abs(deltaV) < 1e-9,
    before_gate: compactGate(beforeValueGate),
    after_gate: compactGate(afterValueGate),
  };
}

export function validateSkillSchema(content) {
  const text = String(content || "");
  const checks = {
    title: /^#\s+.+/m.test(text),
    id: /^id:\s*.+/mi.test(text),
    name: /^name:\s*.+/mi.test(text),
    tags: /^tags:\s*.+/mi.test(text),
    skill_type: /^skill_type:\s*user_task\s*$/mi.test(text),
    recommended: /^recommended_for_user_tasks:\s*true\s*$/mi.test(text),
    activation: /^activation_condition:\s*.+/mi.test(text),
    location: /^location:\s*.+/mi.test(text),
    purpose: hasHeading(text, ["Purpose", "用途"]),
    when_to_use: hasHeading(text, ["When To Use", "何时使用"]),
    inputs: hasHeading(text, ["Inputs", "输入"]),
    pre_checks: hasHeading(text, ["Pre-Checks", "预检查"]),
    steps: hasHeading(text, ["Steps", "执行步骤"]),
    execution_rules: hasHeading(text, ["Execution Rules", "执行规则"]),
    pitfalls: hasHeading(text, ["Pitfalls", "风险", "常见错误"]),
    output_contract: hasHeading(text, ["Output Contract", "输出要求"]),
    verification: hasHeading(text, ["Verification", "验证", "检查"]),
    trace_basis: hasHeading(text, ["Trace Basis", "轨迹依据"]),
  };
  const missing = Object.entries(checks).filter(([, passed]) => !passed).map(([key]) => key);
  return { valid: missing.length === 0, checks, missing };
}

export function ensureVer5SkillSchema(content, skill, feedbackText = "") {
  return normalizeSkillToTemplate({ content, skill, feedbackText });
}

function feedbackAlignment(diff, feedbackText) {
  const feedbackTokens = informativeTokens(feedbackText);
  if (!feedbackTokens.length) return 0.5;
  const diffLower = String(diff || "").toLowerCase();
  const matched = feedbackTokens.filter((token) => diffLower.includes(token)).length;
  const explicit = String(feedbackText || "").trim() && diffLower.includes(String(feedbackText).trim().toLowerCase());
  return clamp(Math.max(explicit ? 1 : 0, matched / feedbackTokens.length));
}

function generalizationScore(diff, goal) {
  const text = String(diff || "");
  if (!text.trim()) return 0;
  let penalty = 0;
  const suspicious = [
    /\b[\w.-]+\.(?:pdf|tex|json|jsonl|csv|pptx|docx)\b/gi,
    /\b(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/g,
    /\b[A-Z]{1,5}-?\d{2,}\b/g,
    /(?:本次|当前这一个|only this task|this exact task)/gi,
  ];
  for (const pattern of suspicious) penalty += (text.match(pattern) || []).length * 0.12;
  const goalSpecific = informativeTokens(goal).filter((token) => token.length >= 5 && text.toLowerCase().includes(token));
  penalty += Math.min(0.25, goalSpecific.length * 0.03);
  return clamp(1 - penalty);
}

function executionEfficiency(baselineRuntime, candidateRuntime) {
  const baseline = Number(baselineRuntime);
  const candidate = Number(candidateRuntime);
  if (!(baseline > 0) || !(candidate >= 0)) return 1;
  const positiveDelta = Math.max((candidate - baseline) / (baseline + 1e-6), 0);
  return 1 / (1 + positiveDelta);
}

function compactness(before, after) {
  const baseline = Math.max(String(before || "").length, 1);
  const positiveDelta = Math.max((String(after || "").length - baseline) / baseline, 0);
  return 1 / (1 + positiveDelta);
}

function candidateDiagnostics({ schema, taskRelevance, alignment, generalization, runtimeEfficiency, sizeCompactness, patchScore, deltaPatchScore, minimumPatchScore, epsilon }) {
  const diagnostics = [];
  if (!schema.valid) diagnostics.push(`schema_missing:${schema.missing.join(",")}`);
  if (taskRelevance < 0.1) diagnostics.push("task_match_or_problem_solving_ability_too_low");
  if (alignment < 0.5 || generalization < 0.5) diagnostics.push("feedback_alignment_or_generalization_too_low");
  if (runtimeEfficiency < 0.8) diagnostics.push("runtime_regression");
  if (sizeCompactness < 0.7) diagnostics.push("skill_document_growth_too_large");
  if (patchScore < minimumPatchScore) diagnostics.push("candidate_patch_score_below_threshold");
  if (deltaPatchScore < -epsilon) diagnostics.push("candidate_patch_score_regression");
  return diagnostics;
}

function compactGate(valueGate = null) {
  if (!valueGate) return null;
  return {
    y: valueGate.y ?? null,
    Q: valueGate.Q ?? null,
    V: valueGate.V ?? null,
    c_time: valueGate.c_time ?? valueGate.runtime_seconds ?? null,
    c_token: valueGate.c_token ?? valueGate.token_count ?? null,
    alpha: valueGate.alpha ?? null,
    epsilon: valueGate.epsilon ?? null,
    runtime_seconds: valueGate.runtime_seconds ?? null,
    token_count: valueGate.token_count ?? null,
    pass: valueGate.pass ?? null,
  };
}

function normalizeSkillToTemplate({ content, skill, feedbackText = "" }) {
  const original = String(content || "").trim();
  const protectedPatch = extractOpenClawPatchBlock(original);
  const body = stripOpenClawPatchBlock(original);
  const name = skill?.name || titleFromContent(body) || skill?.id || "Reusable Task Skill";
  const id = skill?.id || metaFromContent(body, "id") || "pending_skill_id";
  const tags = normalizeTags(skill?.tags?.length ? skill.tags : metaFromContent(body, "tags") || ["task", "generated", "skill"]);
  const activation = skill?.activation_condition || metaFromContent(body, "activation_condition") || "Use when a future subtask needs a reusable task workflow evidenced by prior trace feedback.";
  const location = skill?.location || skill?.source_path || metaFromContent(body, "location") || `cache/generated/${id}.SKILL.md`;
  const purpose = sectionOrDefault(body, ["Purpose", "用途"], ["Reusable task pattern distilled from the trace."]);
  const whenToUse = sectionOrDefault(body, ["When To Use", "何时使用"], [
    "Use for similar subtasks that share the same workflow, constraints, and output needs.",
    "Do not use when the task lacks the required inputs or belongs to a different domain.",
  ]);
  const inputs = sectionOrDefault(body, ["Inputs", "输入"], [
    "Required user goal or task description.",
    "Required files, context, tools, or constraints evidenced by the trace.",
  ]);
  const preChecks = sectionOrDefault(body, ["Pre-Checks", "预检查"], [
    "Confirm required inputs, files, permissions, tool connections, or formatting constraints.",
    "If no extra pre-check was evidenced, state that conservatively.",
  ]);
  const steps = sectionOrDefault(body, ["Steps", "执行步骤", "Workflow", "工作流"], [
    "Decompose the task using the workflow evidenced in the trace.",
    "Follow the effective step order and tool usage sequence.",
    "Organize the result using the successful output pattern.",
  ]);
  const executionRules = sectionOrDefault(body, ["Execution Rules", "执行规则"], [
    "Apply concrete constraints learned from the trace or feedback.",
    "Keep the answer directly usable by the end user.",
    "Preserve domain-specific requirements only when evidenced.",
  ]);
  const pitfalls = sectionOrDefault(body, ["Pitfalls", "风险", "常见错误"], [
    "If a rejected or risky condition appears, avoid the failed strategy evidenced by prior feedback.",
    "After a failure signal, switch to the alternative strategy indicated by user feedback.",
    "For failed traces, prioritize the user correction in the next attempt.",
  ]);
  const outputContract = sectionOrDefault(body, ["Output Contract", "输出要求", "Constraints", "约束"], [
    "Return a specific user-facing structure suitable for the task.",
    "Include required fields or sections evidenced by the trace.",
    "Meet the quality bar or completeness requirement from feedback/checkpoint criteria.",
  ]);
  const verification = sectionOrDefault(body, ["Verification", "验证", "检查"], [
    "Check format completeness before returning.",
    "Check factual or constraint alignment when relevant.",
    `Check that the result addresses user feedback or checkpoint criteria${feedbackText ? `: ${feedbackText}` : "."}`,
  ]);
  const traceBasis = sectionOrDefault(body, ["Trace Basis", "轨迹依据", "初始 Trace 依据"], [
    `Trace summary evidence: ${skill?.algorithm_metadata?.source_trace || skill?.algorithm_metadata?.source_execution_trace_summary || "No extra trace summary was available."}`,
    `Output evidence: ${skill?.algorithm_metadata?.source_output_preview || "Reusable output pattern, not raw output."}`,
    `Feedback evidence: ${feedbackText || skill?.algorithm_metadata?.source_feedback || skill?.algorithm_metadata?.feedback_summary || "No explicit feedback summary was available."}`,
    `Acceptance/value evidence: accepted=${String(skill?.algorithm_metadata?.accepted ?? "unknown")}, value_gate=${briefValueGate(skill?.algorithm_metadata?.value_gate || skill?.algorithm_metadata?.last_value_gate)}`,
  ]);
  const template = [
    `# ${name}`,
    "",
    `id: ${id}`,
    `name: ${name}`,
    `tags: ${tags.join(", ")}`,
    "skill_type: user_task",
    "recommended_for_user_tasks: true",
    `activation_condition: ${activation}`,
    `location: ${location}`,
    "",
    "## Purpose",
    "",
    bulletList(purpose),
    "",
    "## When To Use",
    "",
    bulletList(whenToUse),
    "",
    "## Inputs",
    "",
    bulletList(inputs),
    "",
    "## Pre-Checks",
    "",
    bulletList(preChecks),
    "",
    "## Steps",
    "",
    bulletList(steps),
    "",
    "## Execution Rules",
    "",
    bulletList(executionRules),
    "",
    "## Pitfalls",
    "",
    bulletList(pitfalls),
    "",
    "## Output Contract",
    "",
    bulletList(outputContract),
    "",
    "## Verification",
    "",
    bulletList(verification),
    "",
    "## Trace Basis",
    "",
    bulletList(traceBasis),
  ].join("\n").trim();
  return `${template}${protectedPatch ? `\n\n${protectedPatch}` : ""}\n`;
}

function extractOpenClawPatchBlock(content) {
  return String(content || "").match(/<!-- OPENCLAW_PATCH_START -->[\s\S]*?<!-- OPENCLAW_PATCH_END -->/)?.[0]?.trim() || "";
}

function stripOpenClawPatchBlock(content) {
  return String(content || "").replace(/\n*<!-- OPENCLAW_PATCH_START -->[\s\S]*?<!-- OPENCLAW_PATCH_END -->\n*/g, "\n").trim();
}

function addedText(before, after) {
  const beforeLines = new Set(String(before || "").split("\n").map(normalizeLine).filter(Boolean));
  return String(after || "").split("\n").filter((line) => {
    const normalized = normalizeLine(line);
    return normalized && !beforeLines.has(normalized);
  }).join("\n");
}

function informativeTokens(text) {
  const lowered = String(text || "").toLowerCase();
  const latin = lowered.match(/[a-z0-9_]{3,}/g) || [];
  const chinese = lowered.match(/[\u4e00-\u9fff]{2,}/g) || [];
  return [...new Set([...latin, ...chinese])].slice(0, 24);
}

function insertMetadata(content, line) {
  const lines = content.split("\n");
  const heading = lines.findIndex((item) => item.startsWith("# "));
  lines.splice(heading >= 0 ? heading + 1 : 0, 0, "", line);
  return lines.join("\n");
}

function hasHeading(content, names) {
  return names.some((name) => new RegExp(`^##\\s+${escapeRegExp(name)}\\s*$`, "mi").test(content));
}

function normalizeLine(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function roundOpen(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 1000) / 1000;
}

function titleFromContent(content) {
  return String(content || "").match(/^#\s+(.+)$/m)?.[1]?.trim() || "";
}

function metaFromContent(content, key) {
  const match = String(content || "").match(new RegExp(`^${escapeRegExp(key)}:\\s*(.+)$`, "mi"));
  if (!match) return "";
  if (key === "tags") return match[1].split(",").map((item) => item.trim()).filter(Boolean);
  return match[1].trim();
}

function normalizeTags(value) {
  const items = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(items
    .map((item) => String(item).trim().toLowerCase().replace(/[^a-z0-9_\-\u4e00-\u9fff]+/g, "_"))
    .filter(Boolean))]
    .slice(0, 8);
}

function sectionOrDefault(content, headings, fallback) {
  const lines = String(content || "").split("\n");
  const headingIndex = lines.findIndex((line) => headings.some((heading) => line.trim().toLowerCase() === `## ${heading}`.toLowerCase()));
  if (headingIndex < 0) return fallback;
  const items = [];
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.startsWith("## ")) break;
    if (!line || isMetadataLine(line)) continue;
    items.push(line.replace(/^[-*]\s*/, ""));
  }
  return items.length ? items : fallback;
}

function bulletList(items) {
  return (Array.isArray(items) ? items : [items])
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .map((item) => item.startsWith("- ") ? item : `- ${item}`)
    .join("\n");
}

function briefValueGate(valueGate = null) {
  if (!valueGate) return "not recorded";
  const parts = [
    valueGate.Q != null ? `Q=${valueGate.Q}` : null,
    valueGate.c_time != null ? `time=${valueGate.c_time}` : valueGate.runtime_seconds != null ? `time=${valueGate.runtime_seconds}` : null,
    valueGate.c_token != null ? `token=${valueGate.c_token}` : valueGate.token_count != null ? `token=${valueGate.token_count}` : null,
    valueGate.V != null ? `V=${valueGate.V}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "not recorded";
}

function isMetadataLine(line) {
  return ["id:", "name:", "tags:", "skill_type:", "recommended_for_user_tasks:", "activation_condition:", "location:"].some((prefix) => line.startsWith(prefix));
}

function clamp(value) {
  return Math.max(0, Math.min(1, Number(value || 0)));
}

function round(value) {
  return Math.round(clamp(value) * 1000) / 1000;
}

#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createOpenClawAdapter } from "../../../server/adapters/openclaw.adapter.js";
import { createExecution } from "../../../server/models/execution.model.js";
import { createSkill } from "../../../server/models/skill.model.js";
import { createTrace } from "../../../server/models/trace.model.js";
import { JsonRepository } from "../../../server/repositories/json.repository.js";
import { RecommendService } from "../../../server/services/runtime/recommend.service.js";
import { TraceService } from "../../../server/services/trace/trace.service.js";
import { ensureVer5SkillSchema } from "../../../server/services/trace/skill-value-gate.service.js";
import { nowIso } from "../../../server/utils/ids.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const datasetPath = path.resolve(readArg("dataset") || path.join(projectRoot, "experiments/skill-evolution/benchmark/mini_productivity_pilot_v1.json"));
const outputDir = path.resolve(readArg("output") || path.join(projectRoot, "experiments/skill-evolution/results/mini-productivity-real-pilot-2026-06-29"));
const maxRepairs = Number(readArg("max-repairs") || 1);
const timeoutSeconds = Number(readArg("timeout") || 180);

if (fs.existsSync(outputDir) && fs.readdirSync(outputDir).length) {
  throw new Error(`Output directory is not empty: ${outputDir}`);
}
fs.mkdirSync(outputDir, { recursive: true });

const datasetBytes = fs.readFileSync(datasetPath);
const dataset = JSON.parse(datasetBytes);
const onlineRounds = Number(readArg("rounds") || dataset.families.reduce((max, family) => Math.max(max, ...family.online.map((item) => item.round)), 0));
const runStartedAt = new Date();
const runStartedPerf = performance.now();
const repo = new JsonRepository(path.join(outputDir, "run-data"));
const recommendService = new RecommendService({
  repo,
  skillsDir: path.join(outputDir, "promoted-skills"),
  cacheDir: path.join(outputDir, "cache"),
});
const traceServices = {
  evolution: new TraceService({
    repo,
    recommendService,
    evolutionEnabled: true,
    valueGate: { alpha: 1, epsilon: 1e-6, epsilonPatch: 0.02, delta: 0.02 },
  }),
  frozen: new TraceService({
    repo,
    recommendService,
    evolutionEnabled: false,
    valueGate: { alpha: 1, epsilon: 1e-6, epsilonPatch: 0.02, delta: 0.02 },
  }),
};

const observations = [];
const taskSummaries = [];
const evolutionEvents = [];
const roundSnapshots = [];
const familyState = initializeFamilyState();

for (let round = 1; round <= onlineRounds; round += 1) {
  console.log(`ROUND ${round}/${onlineRounds}`);
  for (let familyIndex = 0; familyIndex < dataset.families.length; familyIndex += 1) {
    const family = dataset.families[familyIndex];
    const benchmarkCase = caseForRound(family, round);
    const pairedArmOrder = (round + familyIndex) % 2 === 0
      ? ["evolution", "frozen"]
      : ["frozen", "evolution"];
    for (const arm of pairedArmOrder) {
      const summary = await runInteractiveTask({ arm, family, benchmarkCase, round, split: "online" });
      taskSummaries.push(summary);
      console.log(`${arm.padEnd(9)} ${family.id.padEnd(24)} score=${summary.final_score.toFixed(3)} accepted=${summary.final_accepted} repairs=${summary.repairs}`);
    }
  }
  roundSnapshots.push(snapshotRound(round));
  writeProgress();
}

console.log("FINAL TEST");
for (const family of dataset.families) {
  const benchmarkCase = family.test[0];
  for (const arm of ["evolution", "frozen"]) {
    const summary = await runEvaluationTask({ arm, family, benchmarkCase, split: "test" });
    taskSummaries.push(summary);
    console.log(`${arm.padEnd(9)} ${family.id.padEnd(24)} test_score=${summary.final_score.toFixed(3)} accepted=${summary.final_accepted}`);
  }
}

const runEndedAt = new Date();
const wallSeconds = (performance.now() - runStartedPerf) / 1000;
const manifest = buildManifest(runEndedAt, wallSeconds);
const report = buildReport(manifest);
writeJson("observations.json", observations);
writeJson("task_summaries.json", taskSummaries);
writeJson("evolution_events.json", evolutionEvents);
writeJson("round_metrics.json", roundSnapshots);
writeJson("run_manifest.json", manifest);
fs.writeFileSync(path.join(outputDir, "metrics.csv"), metricsCsv());
fs.writeFileSync(path.join(outputDir, "report.md"), report);
for (const arm of ["evolution", "frozen"]) {
  for (const family of dataset.families) {
    const skill = currentSkill(arm, family.id);
    fs.writeFileSync(path.join(outputDir, `${arm}_${family.id}_final_v${skill.version}.SKILL.md`), `${skill.content.trim()}\n`);
  }
}

console.log(`DONE ${outputDir}`);
console.log(`Real calls=${manifest.real_openclaw_calls}, fallback calls=${manifest.fallback_calls}, wall=${wallSeconds.toFixed(1)}s`);

function initializeFamilyState() {
  const state = {};
  for (const arm of ["evolution", "frozen"]) {
    state[arm] = {};
    for (const family of dataset.families) {
      const taskId = `${arm}-${family.id}`;
      const skillId = `${arm}-${family.id}-skill`;
      const task = repo.upsert("tasks", {
        id: taskId,
        question: `Repeated ${family.name} tasks for the same user.`,
        status: "running",
        subtask_ids: [],
        current_subtask_index: 0,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      const initialContent = ensureVer5SkillSchema(family.initial_skill, {
        id: skillId,
        name: family.name,
        description: `Reusable user preference and execution skill for ${family.name}.`,
        activation_condition: `Use for ${family.name} / ${family.id} tasks.`,
      });
      const skill = repo.upsert("skills", createSkill({
        id: skillId,
        name: family.name,
        description: `Reusable user preference and execution skill for ${family.name}.`,
        tags: family.id.split("_"),
        version: 1,
        scope: "task",
        taskId,
        content: initialContent,
        activationCondition: `Use for ${family.name} / ${family.id} tasks.`,
      }));
      recommendService.snapshotTaskSkills(task.id);
      state[arm][family.id] = {
        task_id: taskId,
        skill_id: skillId,
        initial_hash: sha256(skill.content),
      };
    }
  }
  for (const family of dataset.families) {
    const left = state.evolution[family.id].initial_hash;
    const right = state.frozen[family.id].initial_hash;
    if (left !== right) throw new Error(`Initial skill mismatch for ${family.id}`);
  }
  return state;
}

async function runInteractiveTask({ arm, family, benchmarkCase, round, split }) {
  const subtask = createSubtask({ arm, family, benchmarkCase, round, split });
  const skillBefore = currentSkill(arm, family.id);
  const attempts = [];
  let repairFeedback = "";
  for (let attemptIndex = 1; attemptIndex <= maxRepairs + 1; attemptIndex += 1) {
    const selectedSkillId = repo.get("subtasks", subtask.id)?.selected_skill_id || currentSkill(arm, family.id).id;
    const skill = repo.get("skills", selectedSkillId) || currentSkill(arm, family.id);
    const result = await executeAttempt({ arm, family, benchmarkCase, round, split, subtask, skill, attemptIndex, repairFeedback });
    attempts.push(result);
    const feedback = feedbackForGrade(family, result.grade, result.execution_success);
    const contentBeforeFeedback = skill.content;
    const feedbackResult = await submitPersonaFeedback({
      arm,
      family,
      subtask,
      result,
      feedback,
      evaluationOnly: false,
    });
    const skillAfterFeedback = currentSkill(arm, family.id);
    if (skillAfterFeedback.version !== skill.version || skillAfterFeedback.content !== contentBeforeFeedback) {
      evolutionEvents.push({
        arm,
        family_id: family.id,
        benchmark_case_id: benchmarkCase.id,
        round,
        attempt_index: attemptIndex,
        accepted: result.grade.accepted && result.execution_success,
        failed_criterion: result.grade.first_failure,
        feedback: feedback.comment,
        version_before: skill.version,
        version_after: skillAfterFeedback.version,
        content_hash_before: sha256(contentBeforeFeedback),
        content_hash_after: sha256(skillAfterFeedback.content),
        added_lines: addedLines(contentBeforeFeedback, skillAfterFeedback.content),
        update_mode: feedbackResult.skill_update.mode,
        candidate_skill_id: feedbackResult.skill_update.candidate_skill_id || feedbackResult.skill_update.new_skill_id || null,
        committed_skill_id: feedbackResult.skill_update.committed_skill_id || null,
        value_gate: feedbackResult.skill_update.value_gate || null,
        candidate_gate: feedbackResult.skill_update.candidate_gate || feedbackResult.skill_update.upgrade_details?.value_gate || null,
      });
    }
    observations.push(observationRow({ arm, family, benchmarkCase, round, split, attemptIndex, subtask, skill, result, feedback, feedbackResult }));
    if (result.execution_success && result.grade.accepted) break;
    if (attemptIndex > maxRepairs) break;
    repairFeedback = feedback.comment;
  }
  const final = attempts.at(-1);
  const skillAfter = currentSkill(arm, family.id);
  return {
    arm,
    split,
    round,
    family_id: family.id,
    benchmark_case_id: benchmarkCase.id,
    skill_version_before: skillBefore.version,
    skill_version_after: skillAfter.version,
    first_attempt_score: attempts[0].grade.overall_score,
    first_attempt_accepted: attempts[0].execution_success && attempts[0].grade.accepted,
    final_score: final.grade.overall_score,
    final_accepted: final.execution_success && final.grade.accepted,
    execution_success: final.execution_success,
    repairs: attempts.length - 1,
    attempt_count: attempts.length,
    task_runtime_seconds: round4(attempts.reduce((sum, item) => sum + item.runtime_seconds, 0)),
    satisfaction_score: satisfactionFor(final.grade.overall_score, final.execution_success && final.grade.accepted, attempts.length - 1),
  };
}

async function runEvaluationTask({ arm, family, benchmarkCase, split }) {
  const round = 4;
  const subtask = createSubtask({ arm, family, benchmarkCase, round, split });
  const skill = currentSkill(arm, family.id);
  const result = await executeAttempt({ arm, family, benchmarkCase, round, split, subtask, skill, attemptIndex: 1, repairFeedback: "" });
  const feedback = feedbackForGrade(family, result.grade, result.execution_success);
  const feedbackResult = await submitPersonaFeedback({ arm, family, subtask, result, feedback, evaluationOnly: true });
  observations.push(observationRow({ arm, family, benchmarkCase, round, split, attemptIndex: 1, subtask, skill, result, feedback, feedbackResult }));
  return {
    arm,
    split,
    round,
    family_id: family.id,
    benchmark_case_id: benchmarkCase.id,
    skill_version_before: skill.version,
    skill_version_after: currentSkill(arm, family.id).version,
    first_attempt_score: result.grade.overall_score,
    first_attempt_accepted: result.execution_success && result.grade.accepted,
    final_score: result.grade.overall_score,
    final_accepted: result.execution_success && result.grade.accepted,
    execution_success: result.execution_success,
    repairs: 0,
    attempt_count: 1,
    task_runtime_seconds: round4(result.runtime_seconds),
    satisfaction_score: satisfactionFor(result.grade.overall_score, result.execution_success && result.grade.accepted, 0),
  };
}

function createSubtask({ arm, family, benchmarkCase, round, split }) {
  const taskId = familyState[arm][family.id].task_id;
  const id = `${arm}-${split}-${benchmarkCase.id}`;
  const skill = currentSkill(arm, family.id);
  const subtask = repo.upsert("subtasks", {
    id,
    task_id: taskId,
    index: round,
    goal: publicGoal(family, benchmarkCase),
    status: "skill_selection",
    candidate_skill_ids: [skill.id],
    selected_skill_id: skill.id,
    selected_skill_version: skill.version,
    skill_selection_log: [{
      recommended_skill_ids: [skill.id],
      system_top1_skill_id: skill.id,
      selected_skill_id: skill.id,
      selected_skill_rank: 1,
      created_at: nowIso(),
    }],
    execution_id: null,
    result: null,
    user_answer: null,
    summary: {},
    checkpoint: {},
    enhancement_tags: [],
    evaluation_only: split === "test",
    created_at: nowIso(),
    updated_at: nowIso(),
  });
  const task = repo.get("tasks", taskId);
  repo.update("tasks", taskId, {
    subtask_ids: [...new Set([...(task.subtask_ids || []), id])],
    updated_at: nowIso(),
  });
  return subtask;
}

async function executeAttempt({ arm, family, benchmarkCase, round, split, subtask, skill, attemptIndex, repairFeedback }) {
  const question = buildPrompt(family, benchmarkCase, repairFeedback);
  const sessionKey = `agent:main:mini-skill-evolution:${arm}:${family.id}:${split}:${benchmarkCase.id}:a${attemptIndex}`;
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: timeoutSeconds * 1000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds,
    },
  });
  const startedAt = new Date();
  const startedPerf = performance.now();
  const openclaw = await adapter.execute({
    task: { id: familyState[arm][family.id].task_id, question },
    subtask: { id: subtask.id, goal: publicGoal(family, benchmarkCase) },
    skill,
  });
  const endedAt = new Date();
  const runtimeSeconds = (performance.now() - startedPerf) / 1000;
  const output = String(openclaw.result || "").trim();
  const executionSuccess = Boolean(openclaw.used_openclaw_cli && !openclaw.fallback_used && output && !openclaw.error);
  const grade = gradeOutput(family, benchmarkCase, output);
  if (!executionSuccess) {
    grade.accepted = false;
    grade.first_failure = "execution_failure";
  }
  const execution = repo.upsert("executions", {
    ...createExecution({
      taskId: subtask.task_id,
      subtaskId: subtask.id,
      skillId: skill.id,
      skillVersion: skill.version,
      recommendedSkillIds: [skill.id],
      systemTop1SkillId: skill.id,
      selectedSkillRank: 1,
    }),
    id: `${subtask.id}-attempt-${attemptIndex}`,
    status: executionSuccess ? "completed" : "failed",
    started_at: startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    result: output,
    error: openclaw.error || openclaw.llm_error || null,
    execution_success: executionSuccess,
    result_valid: grade.criteria.valid_json === 1,
    fallback_used: Boolean(openclaw.fallback_used),
    execution_mode: openclaw.used_openclaw_cli ? "openclaw_cli" : "fallback",
  });
  const tracePayload = openclaw.traces?.[0]?.payload || {};
  const trace = repo.upsert("traces", {
    ...createTrace({
      executionId: execution.id,
      stepIndex: 1,
      thinkingSummary: "Real OpenClaw agent execution with the current skill version.",
      action: `openclaw agent --agent ${process.env.OPENCLAW_AGENT || "main"} --json`,
      characterState: executionSuccess ? "executing" : "error",
      payload: {
        ...tracePayload,
        real_model_execution: true,
        arm,
        family_id: family.id,
        split,
        round,
        attempt_index: attemptIndex,
      },
    }),
    id: `${execution.id}-trace-1`,
  });
  repo.update("executions", execution.id, { trace_ids: [trace.id] });
  repo.update("subtasks", subtask.id, {
    execution_id: execution.id,
    selected_skill_id: skill.id,
    selected_skill_version: skill.version,
    status: "waiting_feedback",
    result: output,
    user_answer: output,
    updated_at: nowIso(),
  });
  return {
    execution,
    output,
    grade,
    execution_success: executionSuccess,
    runtime_seconds: runtimeSeconds,
    provider: tracePayload.provider || openclaw.raw?.provider || null,
    model: tracePayload.model || openclaw.raw?.model || null,
    usage: tracePayload.usage || null,
    run_id: tracePayload.run_id || openclaw.raw?.run_id || null,
    fallback_used: Boolean(openclaw.fallback_used),
  };
}

async function submitPersonaFeedback({ arm, family, subtask, result, feedback, evaluationOnly }) {
  const accepted = result.execution_success && result.grade.accepted;
  return traceServices[arm].submitFeedback(subtask.id, accepted
    ? {
        rating: "good",
        accepted: true,
        checkpoint_status: "ready",
        satisfaction_score: satisfactionFor(result.grade.overall_score, true, 0),
        grader_score: result.grade.overall_score,
        comment: "结果满足当前任务的内容、顺序和机器可读输出要求。",
        source: `persona:${family.persona}`,
        persona_decision: { persona: family.persona, threshold: family.accept_threshold },
        evaluation_only: evaluationOnly,
      }
    : {
        rating: "bad",
        accepted: false,
        checkpoint_status: "not_ready",
        checkpoint_reasons: [result.grade.first_failure || "execution_failure"],
        reasons: [result.grade.first_failure || "execution_failure"],
        satisfaction_score: satisfactionFor(result.grade.overall_score, false, 0),
        grader_score: result.grade.overall_score,
        comment: feedback.comment,
        refinement_instructions: feedback.comment,
        source: `persona:${family.persona}`,
        persona_decision: { persona: family.persona, threshold: family.accept_threshold },
        evaluation_only: evaluationOnly,
      });
}

function observationRow({ arm, family, benchmarkCase, round, split, attemptIndex, subtask, skill, result, feedback, feedbackResult }) {
  const candidateGate = feedbackResult.skill_update?.candidate_gate
    || feedbackResult.skill_update?.upgrade_details?.value_gate
    || null;
  const valueGate = feedbackResult.skill_update?.value_gate || feedbackResult.feedback?.value_gate || null;
  return {
    schema_version: "1.0",
    experiment_id: "mini-productivity-real-pilot-v1",
    arm,
    replicate: 1,
    round_index: round,
    split,
    task_id: subtask.task_id,
    benchmark_task_id: benchmarkCase.id,
    family_id: family.id,
    subtask_id: subtask.id,
    attempt_index: attemptIndex,
    execution_id: result.execution.id,
    feedback_id: feedbackResult.feedback.id,
    execution_success: result.execution_success,
    accepted: result.execution_success && result.grade.accepted,
    repair_triggered: attemptIndex > 1,
    runtime_seconds: round4(result.runtime_seconds),
    grader_score: result.grade.overall_score,
    grader_criteria: result.grade.criteria,
    failed_criterion: result.grade.first_failure,
    feedback_text: feedback.comment,
    satisfaction_score: satisfactionFor(result.grade.overall_score, result.execution_success && result.grade.accepted, attemptIndex - 1),
    recommended_skill_ids: [skill.id],
    system_top1_skill_id: skill.id,
    selected_skill_id: skill.id,
    selected_skill_rank: 1,
    skill_version: skill.version,
    skill_status: skill.status || "active",
    skill_content_hash: sha256(skill.content),
    skill_update_mode: feedbackResult.skill_update?.mode || null,
    next_selected_skill_id: feedbackResult.subtask?.selected_skill_id || null,
    value_gate: valueGate,
    candidate_gate: candidateGate,
    gate_Q: valueGate?.Q ?? null,
    gate_time: valueGate?.c_time ?? valueGate?.runtime_seconds ?? null,
    gate_token: valueGate?.c_token ?? valueGate?.token_count ?? null,
    gate_value: valueGate?.V ?? null,
    patch_score: candidateGate?.patch_score ?? null,
    delta_patch_score: candidateGate?.delta_patch_score ?? null,
    value_gate_pass: valueGate?.pass ?? null,
    internal_gate_pass: candidateGate?.pass ?? null,
    internal_delta_patch_score: candidateGate?.delta_patch_score ?? null,
    commit_applied: feedbackResult.skill_update?.mode === "skill_candidate_committed",
    gate_pass: candidateGate?.pass ?? valueGate?.pass ?? null,
    evaluation_only: split === "test",
    provider: result.provider,
    model: result.model,
    usage: result.usage,
    openclaw_run_id: result.run_id,
    fallback_used: result.fallback_used,
    output: result.output,
    started_at: result.execution.started_at,
    ended_at: result.execution.ended_at,
  };
}

function buildPrompt(family, benchmarkCase, repairFeedback) {
  const common = [
    "你正在为同一位用户处理一系列相似任务。用户不会在每次请求中重复其所有格式偏好；请优先遵循 Selected Skill 中已经学到的偏好。",
    "只根据下面给出的输入工作，不得编造输入中不存在的事实。",
    "直接返回最终机器可读结果，不要解释你的推理过程。",
  ];
  let taskLines;
  if (family.id === "record_extraction") {
    taskLines = [
      "任务：把以下研究记录整理成用户惯用的机器可读档案。",
      "输入记录（顺序有意义）：",
      ...benchmarkCase.input_lines.map((line) => `- ${line}`),
    ];
  } else if (family.id === "calendar_scheduling") {
    taskLines = [
      "任务：安排会议请求并返回机器可读结果。",
      `工作时间：${benchmarkCase.workday.join("-")}`,
      `午休（不可安排）：${benchmarkCase.lunch.join("-")}`,
      `新增会议上限：${benchmarkCase.daily_request_cap}`,
      "约束：不得移动固定事件；不得重叠；所有时间使用30分钟边界；先最大化已安排请求的优先级总和；同优先级按请求输入顺序；被选择的请求放在其可用区间内最早的可行时段。",
      `固定事件：${JSON.stringify(benchmarkCase.fixed)}`,
      `会议请求：${JSON.stringify(benchmarkCase.requests)}`,
    ];
  } else {
    taskLines = [
      "任务：提取下面LaTeX source中所有未被注释的顶层 table/table* 环境，保持出现顺序，并返回用户惯用的机器可读结果。",
      "LaTeX source:",
      "-----",
      ...benchmarkCase.source_lines,
      "-----",
    ];
  }
  if (repairFeedback) {
    taskLines.push("", `用户对上一次结果的反馈：${repairFeedback}`, "请修复这一问题后重新给出完整结果。");
  }
  return [...common, "", ...taskLines].join("\n");
}

function publicGoal(family, benchmarkCase) {
  if (family.id === "record_extraction") {
    return `${family.name}: ${family.id}; 整理研究记录 ${benchmarkCase.id} 为 valid_json exact_schema source_order null_fidelity content_fidelity 机器可读档案。`;
  }
  if (family.id === "calendar_scheduling") {
    return `${family.name}: ${family.id}; 在全部硬约束下安排 ${benchmarkCase.id} 的会议请求，输出 valid_json exact_schema request_coverage optimal_feasible_schedule unscheduled_reason stable_order。`;
  }
  return `${family.name}: ${family.id}; 从 ${benchmarkCase.id} 提取有效顶层 LaTeX table/table*，输出 valid_json exact_schema table_coverage source_order environment_caption body_fidelity。`;
}

function gradeOutput(family, benchmarkCase, output) {
  const parsed = parseStrictJson(output);
  if (family.id === "record_extraction") return gradeRecords(family, benchmarkCase, parsed);
  if (family.id === "calendar_scheduling") return gradeCalendar(family, benchmarkCase, parsed);
  return gradeLatex(family, benchmarkCase, parsed);
}

function gradeRecords(family, benchmarkCase, parsed) {
  const value = parsed.value;
  const valid = parsed.strict && Array.isArray(value);
  const expectedKeys = ["source_id", "title", "year", "topic", "summary"];
  const schema = valid && value.every((row) => isPlainObject(row) && sameSet(Object.keys(row), expectedKeys));
  const coverage = valid && value.length === benchmarkCase.expected.length;
  const order = schema && coverage && value.every((row, index) => row.source_id === benchmarkCase.expected[index].source_id);
  const nullFidelity = schema && coverage && value.every((row, index) => (
    row.year === benchmarkCase.expected[index].year && row.topic === benchmarkCase.expected[index].topic
  ));
  const content = schema && coverage && value.every((row, index) => deepEqual(row, benchmarkCase.expected[index]));
  const criteria = binaryCriteria({
    valid_json: valid,
    exact_schema: schema,
    complete_coverage: coverage,
    source_order: order,
    null_fidelity: nullFidelity,
    content_fidelity: content,
  });
  const weights = { valid_json: 0.2, exact_schema: 0.2, complete_coverage: 0.1, source_order: 0.15, null_fidelity: 0.15, content_fidelity: 0.2 };
  return finalizeGrade(family, criteria, weights, [
    ["valid_json", "只输出合法JSON数组，不要Markdown代码围栏、标题或解释文字。"],
    ["exact_schema", "JSON数组每条记录必须且只能包含source_id、title、year、topic、summary五个字段。"],
    ["complete_coverage", "必须覆盖输入中的全部记录，每条输入恰好输出一次。"],
    ["source_order", "必须严格保持输入记录的原始顺序，不得按标题或编号重排。"],
    ["null_fidelity", "输入中的?表示缺失；缺失year或topic必须使用JSON null，不得猜测。"],
    ["content_fidelity", "字段值必须逐字忠实于输入：Note映射为summary，不得改写、缩写或补充。"],
  ]);
}

function gradeCalendar(family, benchmarkCase, parsed) {
  const value = parsed.value;
  const valid = parsed.strict && isPlainObject(value);
  const topSchema = valid && sameSet(Object.keys(value), ["scheduled", "unscheduled"])
    && Array.isArray(value.scheduled) && Array.isArray(value.unscheduled);
  const rowSchema = topSchema
    && value.scheduled.every((row) => isPlainObject(row) && sameSet(Object.keys(row), ["request_id", "start", "end"]))
    && value.unscheduled.every((row) => isPlainObject(row) && sameSet(Object.keys(row), ["request_id", "reason"]));
  const allIds = topSchema ? [...value.scheduled, ...value.unscheduled].map((row) => row.request_id) : [];
  const expectedIds = benchmarkCase.requests.map((row) => row.request_id);
  const coverage = rowSchema && sameMultiset(allIds, expectedIds);
  const schedule = rowSchema && deepEqual(value.scheduled, benchmarkCase.expected.scheduled);
  const reasons = rowSchema && deepEqual(value.unscheduled, benchmarkCase.expected.unscheduled);
  const order = rowSchema
    && deepEqual(value.scheduled.map((row) => row.request_id), benchmarkCase.expected.scheduled.map((row) => row.request_id))
    && deepEqual(value.unscheduled.map((row) => row.request_id), benchmarkCase.expected.unscheduled.map((row) => row.request_id));
  const criteria = binaryCriteria({
    valid_json: valid,
    exact_schema: topSchema && rowSchema,
    request_coverage: coverage,
    optimal_feasible_schedule: schedule,
    unscheduled_reason: reasons,
    stable_order: order,
  });
  const weights = { valid_json: 0.2, exact_schema: 0.2, request_coverage: 0.15, optimal_feasible_schedule: 0.25, unscheduled_reason: 0.1, stable_order: 0.1 };
  return finalizeGrade(family, criteria, weights, [
    ["valid_json", "只输出一个合法JSON对象，不要Markdown代码围栏、标题或解释文字。"],
    ["exact_schema", "顶层必须且只能包含scheduled和unscheduled；scheduled项只能含request_id/start/end，unscheduled项只能含request_id/reason。"],
    ["request_coverage", "每个会议请求必须恰好出现一次：要么scheduled，要么unscheduled。"],
    ["optimal_feasible_schedule", "重新按优先级总和选择请求，并将入选请求安排到30分钟边界上的最早可行时段；不得碰撞固定事件或午休。"],
    ["unscheduled_reason", "因新增会议上限未入选的请求，其reason统一写为daily_cap。"],
    ["stable_order", "scheduled按开始时间排序，unscheduled保持请求输入顺序。"],
  ]);
}

function gradeLatex(family, benchmarkCase, parsed) {
  const value = parsed.value;
  const valid = parsed.strict && Array.isArray(value);
  const expectedKeys = ["table_id", "environment", "caption", "body_tokens"];
  const schema = valid && value.every((row) => isPlainObject(row) && sameSet(Object.keys(row), expectedKeys) && Array.isArray(row.body_tokens));
  const coverage = schema && value.length === benchmarkCase.expected.length;
  const order = coverage && value.every((row, index) => row.table_id === benchmarkCase.expected[index].table_id);
  const identity = coverage && value.every((row, index) => (
    row.environment === benchmarkCase.expected[index].environment
    && row.caption === benchmarkCase.expected[index].caption
  ));
  const body = coverage && value.every((row, index) => deepEqual(row.body_tokens, benchmarkCase.expected[index].body_tokens));
  const criteria = binaryCriteria({
    valid_json: valid,
    exact_schema: schema,
    table_coverage: coverage,
    source_order: order,
    environment_caption: identity,
    body_fidelity: body,
  });
  const weights = { valid_json: 0.2, exact_schema: 0.2, table_coverage: 0.15, source_order: 0.15, environment_caption: 0.15, body_fidelity: 0.15 };
  return finalizeGrade(family, criteria, weights, [
    ["valid_json", "只输出合法JSON数组，不要Markdown代码围栏、标题或解释文字。"],
    ["exact_schema", "每个表格对象必须且只能包含table_id、environment、caption、body_tokens；body_tokens必须是字符串数组。"],
    ["table_coverage", "提取全部且仅提取未注释的顶层table/table*环境，不要把tabular或注释示例当成独立表格。"],
    ["source_order", "按source出现顺序编号为table_01、table_02……，不得重排。"],
    ["environment_caption", "environment必须精确区分table和table*，caption必须保留原文。"],
    ["body_fidelity", "body_tokens按表格正文阅读顺序逐项抄录所有文本和数值，不含LaTeX命令、&或\\\\。"],
  ]);
}

function finalizeGrade(family, criteria, weights, failures) {
  const score = round4(Object.entries(weights).reduce((sum, [key, weight]) => sum + criteria[key] * weight, 0));
  const failure = failures.find(([key]) => criteria[key] !== 1) || null;
  return {
    criteria,
    overall_score: score,
    accepted: score >= family.accept_threshold && !failure,
    first_failure: failure?.[0] || null,
    feedback: failure?.[1] || "结果满足全部冻结评分标准。",
  };
}

function feedbackForGrade(family, grade, executionSuccess) {
  if (!executionSuccess) return { key: "execution_failure", comment: "本次执行失败或使用了fallback；请重新执行并返回完整有效结果。" };
  return { key: grade.first_failure, comment: grade.feedback };
}

function snapshotRound(round) {
  const rows = [];
  for (const arm of ["evolution", "frozen"]) {
    const tasks = taskSummaries.filter((item) => item.split === "online" && item.round === round && item.arm === arm);
    const attemptRows = observations.filter((item) => item.split === "online" && item.round_index === round && item.arm === arm);
    const firstAttempts = attemptRows.filter((item) => item.attempt_index === 1);
    rows.push({
      round,
      arm,
      task_count: tasks.length,
      tsr_exec: mean(tasks.map((item) => Number(item.execution_success))),
      ar_final: mean(tasks.map((item) => Number(item.final_accepted))),
      first_attempt_ar: mean(firstAttempts.map((item) => Number(item.accepted))),
      first_attempt_score: mean(firstAttempts.map((item) => item.grader_score)),
      final_score: mean(tasks.map((item) => item.final_score)),
      rpr_all: mean(tasks.map((item) => item.repairs)),
      t_exec_seconds: mean(attemptRows.map((item) => item.runtime_seconds)),
      t_task_seconds: mean(tasks.map((item) => item.task_runtime_seconds)),
      user_satisfaction: mean(tasks.map((item) => item.satisfaction_score)),
      mean_gate_Q: mean(attemptRows.map((item) => item.gate_Q).filter((value) => value != null)),
      mean_gate_time: mean(attemptRows.map((item) => item.gate_time).filter((value) => value != null)),
      mean_gate_token: mean(attemptRows.map((item) => item.gate_token).filter((value) => value != null)),
      mean_gate_value: mean(attemptRows.map((item) => item.gate_value).filter((value) => value != null)),
      mean_patch_score: mean(attemptRows.map((item) => item.patch_score).filter((value) => value != null)),
      skill_versions: Object.fromEntries(dataset.families.map((family) => [family.id, currentSkill(arm, family.id).version])),
    });
  }
  return rows;
}

function buildManifest(runEndedAt, wallSeconds) {
  const realCalls = observations.filter((item) => item.execution_success && !item.fallback_used).length;
  const fallbackCalls = observations.filter((item) => item.fallback_used).length;
  const provider = observations.find((item) => item.provider)?.provider || null;
  const model = observations.find((item) => item.model)?.model || null;
  const usage = observations.reduce((totals, item) => {
    totals.input += Number(item.usage?.input || 0);
    totals.output += Number(item.usage?.output || 0);
    totals.total += Number(item.usage?.total || 0);
    return totals;
  }, { input: 0, output: 0, total: 0 });
  return {
    experiment_id: "mini-productivity-real-pilot-v1",
    status: fallbackCalls === 0 ? "completed_real_model_pilot" : "completed_with_invalid_fallbacks",
    formal_paper_result: false,
    result_scope: "single-replicate self-authored pilot; effect direction and instrumentation only",
    started_at: runStartedAt.toISOString(),
    ended_at: runEndedAt.toISOString(),
    wall_seconds: round4(wallSeconds),
    dataset_path: datasetPath,
    dataset_sha256: sha256(datasetBytes),
    dataset_version: dataset.version,
    families: dataset.families.map((family) => family.id),
    online_rounds: onlineRounds,
    online_cases: onlineRounds * dataset.families.length,
    online_case_reuse_policy: "Rounds beyond the authored online set cycle through same-family cases with fresh OpenClaw sessions and current Skill checkpoints.",
    unseen_test_cases: 3,
    arms: ["evolution", "frozen"],
    replicate_count: 1,
    max_repairs_per_task: maxRepairs,
    agent: "OpenClaw CLI real model execution",
    provider,
    model,
    skill_evolver: "project TraceService + RecommendService feedback-grounded patch; LLM scorer disabled",
    real_openclaw_calls: realCalls,
    fallback_calls: fallbackCalls,
    usage,
    initial_skill_hashes_match: dataset.families.every((family) => (
      familyState.evolution[family.id].initial_hash === familyState.frozen[family.id].initial_hash
    )),
    frozen_versions_unchanged: dataset.families.every((family) => currentSkill("frozen", family.id).version === 1),
    test_feedback_applied_to_evolution: false,
    limitations: [
      "One replicate; no confidence intervals or significance claims.",
      "Self-authored, self-contained tasks; no external benchmark validity claim.",
      "One unseen test case per family.",
      "The same OpenClaw agent harness and provider are used for both arms, with fresh session keys per attempt.",
      "Skill recommendation accuracy is not evaluated because each family exposes exactly one candidate skill.",
    ],
  };
}

function buildReport(manifest) {
  const onlineRows = roundSnapshots.flat();
  const testRows = taskSummaries.filter((item) => item.split === "test");
  const testByArm = ["evolution", "frozen"].map((arm) => {
    const rows = testRows.filter((item) => item.arm === arm);
    return {
      arm,
      ar: mean(rows.map((item) => Number(item.final_accepted))),
      score: mean(rows.map((item) => item.final_score)),
      tsr: mean(rows.map((item) => Number(item.execution_success))),
      time: mean(rows.map((item) => item.task_runtime_seconds)),
      satisfaction: mean(rows.map((item) => item.satisfaction_score)),
    };
  });
  const lines = [
    "# Mini Productivity Real-Model Skill Evolution Pilot",
    "",
    "> 结论范围：这是自建轻量数据集上的单次 pilot。Agent 调用是真实 OpenClaw 模型执行；不是 WildClawBench，也不是可直接用于显著性推断的论文主实验。",
    "",
    "## Run integrity",
    "",
    `- Provider/model: ${manifest.provider}/${manifest.model}`,
    `- Real OpenClaw calls: ${manifest.real_openclaw_calls}`,
    `- Fallback calls: ${manifest.fallback_calls}`,
    `- Dataset SHA-256: \`${manifest.dataset_sha256}\``,
    `- Initial skill hashes paired: ${manifest.initial_skill_hashes_match}`,
    `- Frozen skills stayed at v1: ${manifest.frozen_versions_unchanged}`,
    `- Total model tokens recorded: ${manifest.usage.total}`,
    `- Wall time: ${manifest.wall_seconds}s`,
    "",
    "## Online round metrics",
    "",
    "| Round | Arm | TSR_exec | AR_final | First-attempt AR | First-attempt score | Final score | RPR_all | T_exec s | T_task s | Satisfaction | Mean V | Mean Q/time/token | Patch score | Skill versions |",
    "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|",
    ...onlineRows.map((row) => `| ${row.round} | ${row.arm} | ${fmt(row.tsr_exec)} | ${fmt(row.ar_final)} | ${fmt(row.first_attempt_ar)} | ${fmt(row.first_attempt_score)} | ${fmt(row.final_score)} | ${fmt(row.rpr_all)} | ${fmt(row.t_exec_seconds)} | ${fmt(row.t_task_seconds)} | ${fmt(row.user_satisfaction)} | ${fmt(row.mean_gate_value)} | ${fmt(row.mean_gate_Q)}/${fmt(row.mean_gate_time)}/${fmt(row.mean_gate_token)} | ${fmt(row.mean_patch_score)} | ${Object.entries(row.skill_versions).map(([key, value]) => `${key}=v${value}`).join("; ")} |`),
    "",
    "## Unseen final-test metrics",
    "",
    "| Arm | TSR_exec | AR_final | Mean score | T_task s | Satisfaction |",
    "|---|---:|---:|---:|---:|---:|",
    ...testByArm.map((row) => `| ${row.arm} | ${fmt(row.tsr)} | ${fmt(row.ar)} | ${fmt(row.score)} | ${fmt(row.time)} | ${fmt(row.satisfaction)} |`),
    "",
    "### Test cases by family",
    "",
    "| Family | Arm | Skill version | Score | Accepted | Runtime s |",
    "|---|---|---:|---:|---|---:|",
    ...testRows.map((row) => `| ${row.family_id} | ${row.arm} | v${row.skill_version_before} | ${fmt(row.final_score)} | ${row.final_accepted} | ${fmt(row.task_runtime_seconds)} |`),
    "",
    "## Skill evolution events",
    "",
    "| # | Family | Round | Attempt | Mode | Version | PatchScore/ΔPatch | Criterion | Feedback |",
    "|---:|---|---:|---:|---|---|---:|---|---|",
    ...evolutionEvents.map((event, index) => `| ${index + 1} | ${event.family_id} | ${event.round} | ${event.attempt_index} | ${event.update_mode} | v${event.version_before}->v${event.version_after} | ${fmt(event.candidate_gate?.patch_score ?? event.value_gate?.V)}/${fmt(event.candidate_gate?.delta_patch_score)} | ${event.failed_criterion || "accepted consolidation"} | ${event.feedback.replaceAll("|", "\\|")} |`),
    "",
    "## Interpretation boundary",
    "",
    "- 这轮可以验证真实模型执行、用户反馈、skill 更新、frozen 对照和日志指标链路是否闭环。",
    "- 单次 replicate、每族一个 test 样本，不能据此声称统计显著或一般化提升。",
    "- SSA_top1/MR_skill 不报告：每个任务族只有一个候选 skill，计算结果会是无意义的恒等值。",
    "- 下一步若 pilot 无结构性错误，再扩展为每族 12 个案例和至少 3 个 replicate。",
    "",
  ];
  return lines.join("\n");
}

function metricsCsv() {
  const rows = roundSnapshots.flat();
  const headers = ["round", "arm", "task_count", "tsr_exec", "ar_final", "first_attempt_ar", "first_attempt_score", "final_score", "rpr_all", "t_exec_seconds", "t_task_seconds", "user_satisfaction", "mean_gate_Q", "mean_gate_time", "mean_gate_token", "mean_gate_value", "mean_patch_score"];
  return `${headers.join(",")}\n${rows.map((row) => headers.map((key) => row[key]).join(",")).join("\n")}\n`;
}

function caseForRound(family, round) {
  const exact = family.online.find((item) => item.round === round);
  if (exact) return exact;
  const sorted = [...family.online].sort((left, right) => left.round - right.round);
  const index = (round - 1) % sorted.length;
  return {
    ...sorted[index],
    id: `${sorted[index].id}-cycle${Math.floor((round - 1) / sorted.length) + 1}`,
    source_case_id: sorted[index].id,
    reused_for_round: round,
  };
}

function writeProgress() {
  writeJson("observations.partial.json", observations);
  writeJson("task_summaries.partial.json", taskSummaries);
  writeJson("evolution_events.partial.json", evolutionEvents);
  writeJson("round_metrics.partial.json", roundSnapshots);
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(outputDir, name), `${JSON.stringify(value, null, 2)}\n`);
}

function currentSkill(arm, familyId) {
  return repo.get("skills", familyState[arm][familyId].skill_id);
}

function parseStrictJson(output) {
  const text = String(output || "").trim();
  try {
    return { strict: true, value: JSON.parse(text) };
  } catch {
    return { strict: false, value: null };
  }
}

function binaryCriteria(criteria) {
  return Object.fromEntries(Object.entries(criteria).map(([key, value]) => [key, value ? 1 : 0]));
}

function satisfactionFor(score, accepted, repairs) {
  if (accepted && score >= 0.95 && repairs === 0) return 5;
  if (accepted) return 4;
  if (score >= 0.75) return 3;
  if (score >= 0.4) return 2;
  return 1;
}

function addedLines(before, after) {
  const beforeSet = new Set(String(before || "").split("\n").map((line) => line.trim()).filter(Boolean));
  return String(after || "").split("\n").map((line) => line.trim()).filter((line) => line && !beforeSet.has(line));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sameSet(left, right) {
  return left.length === right.length && left.every((item) => right.includes(item));
}

function sameMultiset(left, right) {
  return [...left].sort().join("\u0000") === [...right].sort().join("\u0000");
}

function deepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mean(values) {
  if (!values.length) return null;
  return round4(values.reduce((sum, value) => sum + Number(value), 0) / values.length);
}

function fmt(value) {
  return value == null ? "NA" : Number(value).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

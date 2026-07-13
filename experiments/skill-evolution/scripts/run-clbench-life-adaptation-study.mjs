#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createOpenClawAdapter } from "../../../server/adapters/openclaw.adapter.js";
import { evaluateSkillCandidate, ensureVer5SkillSchema } from "../../../server/services/trace/skill-value-gate.service.js";

const trainPath = path.resolve(readArg("train") || "experiments/skill-evolution/benchmark/clbench-life/splits-10pct/clbench-life-train10.jsonl");
const testPath = path.resolve(readArg("test") || "experiments/skill-evolution/benchmark/clbench-life/splits-10pct/clbench-life-test10.jsonl");
const outputDir = path.resolve(readArg("output") || "experiments/skill-evolution/results/clbench-life-adaptation-10pct-2026-07-06");
const cycles = Math.max(1, Number(readArg("cycles") || 5));
const maxRepairs = Math.max(0, Number(readArg("max-repairs") || 1));
const acceptThreshold = Number(readArg("accept-threshold") || 0.85);
const timeoutSeconds = Number(readArg("timeout") || 300);
const testWorkers = Math.max(1, Number(readArg("test-workers") || 3));
const skipTrain = process.argv.includes("--skip-train");
const skipTest = process.argv.includes("--skip-test");
const freezeSkillUpdates = process.argv.includes("--freeze-skill-updates") || skipTrain;

if (fs.existsSync(outputDir) && fs.readdirSync(outputDir).length && !process.argv.includes("--resume")) {
  throw new Error(`Output directory is not empty: ${outputDir}. Pass --resume or choose a new output.`);
}
fs.mkdirSync(outputDir, { recursive: true });

const trainRows = readJsonl(trainPath);
const testRows = readJsonl(testPath);
const runStartedAt = new Date();
const trainObsPath = path.join(outputDir, "train_observations.jsonl");
const testObsPath = path.join(outputDir, "test_observations.jsonl");
const eventPath = path.join(outputDir, "skill_events.jsonl");
for (const filePath of [trainObsPath, testObsPath, eventPath]) {
  if (!process.argv.includes("--resume")) fs.writeFileSync(filePath, "");
}

const categorySkills = initializeSkills([...trainRows, ...testRows]);
const trainObservations = [];
const skillEvents = [];
const wallStarted = performance.now();

if (!skipTrain) {
  console.log(`TRAIN start rows=${trainRows.length} cycles=${cycles} maxRepairs=${maxRepairs} freezeSkillUpdates=${freezeSkillUpdates}`);
  await Promise.all([...groupBy(trainRows, rowCategory).entries()].map(async ([category, rows], categoryIndex) => {
    await runTrainCategory(category, rows, categoryIndex);
  }));
} else {
  console.log(`TRAIN skipped; using initial frozen skills for test evaluation.`);
}
const cycleMetrics = skipTrain ? [] : buildCycleMetrics(trainObservations);
writeJson("cycle_metrics.json", cycleMetrics);
writeJson("final_skills.json", Object.fromEntries([...categorySkills.entries()].map(([category, skill]) => [category, sanitizeSkillForJson(skill)])));

let testObservations = [];
if (!skipTest) {
  console.log(`TEST start rows=${testRows.length}`);
  testObservations = await mapWithConcurrency(testRows, testWorkers, async (row, index) => runTestTask(row, index));
  writeJson("test_metrics.json", buildTestMetrics(testObservations));
}

const manifest = {
  experiment_id: "clbench-life-adaptation-10pct",
  started_at: runStartedAt.toISOString(),
  ended_at: new Date().toISOString(),
  wall_seconds: roundSeconds(performance.now() - wallStarted),
  train_path: trainPath,
  test_path: testPath,
  train_rows: trainRows.length,
  test_rows: testRows.length,
  cycles,
  max_repairs: maxRepairs,
  skip_train: skipTrain,
  freeze_skill_updates: freezeSkillUpdates,
  accept_threshold: acceptThreshold,
  train_sha256: sha256(fs.readFileSync(trainPath)),
  test_sha256: sha256(fs.readFileSync(testPath)),
  executor: "OpenClaw CLI",
  proxy_grader: "same OpenClaw model; not official CL-bench Life judge",
  feedback_policy: "Simulated user feedback from proxy rubric failures; train split only.",
  clbench_official_score: false,
};
writeJson("run_manifest.json", manifest);
fs.writeFileSync(path.join(outputDir, "report.md"), buildReport({ manifest, cycleMetrics, testMetrics: skipTest ? null : buildTestMetrics(testObservations) }));
console.log(JSON.stringify({
  outputDir,
  train_rows: trainRows.length,
  test_rows: skipTest ? 0 : testRows.length,
  cycle_metrics: cycleMetrics.map(({ cycle, cumulative }) => ({ cycle, cumulative })),
  test_metrics: skipTest ? null : buildTestMetrics(testObservations).aggregate,
  wall_seconds: manifest.wall_seconds,
}, null, 2));

async function runTrainCategory(category, rows, categoryIndex) {
  const batches = splitIntoCycles(rows, cycles);
  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    const batch = batches[cycle - 1] || [];
    for (let localIndex = 0; localIndex < batch.length; localIndex += 1) {
      const row = batch[localIndex];
      const observation = await runTrainTask({ row, cycle, categoryIndex, localIndex });
      trainObservations.push(observation);
      appendJsonl(trainObsPath, observation);
      console.log(`TRAIN cycle=${cycle}/${cycles} category=${shortCategory(category)} task=${row.metadata.task_id} accepted=${observation.final.user_accepted} score=${observation.final.rubric_score} repairs=${observation.repairs}`);
    }
  }
}

async function runTrainTask({ row, cycle, categoryIndex, localIndex }) {
  const category = rowCategory(row);
  const stableBefore = cloneSkill(categorySkills.get(category));
  const attempts = [];
  let activeSkill = cloneSkill(stableBefore);
  let feedback = null;
  let candidate = null;
  for (let attemptIndex = 0; attemptIndex <= maxRepairs; attemptIndex += 1) {
    const execution = await executeClbenchRow({
      row,
      skill: activeSkill,
      phase: "train",
      cycle,
      attemptIndex,
      feedback,
      sessionSuffix: `${categoryIndex}:${cycle}:${localIndex}:a${attemptIndex}`,
    });
    const grade = await gradeClbenchOutput({ row, modelOutput: execution.model_output, phase: "train", sessionSuffix: `${categoryIndex}:${cycle}:${localIndex}:a${attemptIndex}` });
    const user = simulateUserFeedback({ row, grade, execution, attemptIndex });
    attempts.push({ attempt_index: attemptIndex, skill: sanitizeSkillForJson(activeSkill), execution, grade, user });
    if (user.accepted) {
      if (!freezeSkillUpdates && activeSkill.status === "candidate" && candidate?.candidate_gate?.pass) {
        const postGate = evaluateSkillCandidate({
          goal: taskGoal(row),
          stableSkill: stableBefore,
          candidateSkill: activeSkill,
          feedbackText: candidate.feedback_text,
          baselineRuntime: stableBefore.initial_runtime_seconds,
          candidateRuntime: execution.runtime_seconds,
          epsilon: 0.02,
        });
        if (postGate.pass) {
          const committed = {
            ...activeSkill,
            id: stableBefore.id,
            status: "active",
            version: Math.max(stableBefore.version + 1, activeSkill.version),
            last_candidate_patch_score: postGate.patch_score,
            initial_runtime_seconds: stableBefore.initial_runtime_seconds ?? execution.runtime_seconds,
          };
          categorySkills.set(category, committed);
          recordSkillEvent({
            row,
            cycle,
            mode: "skill_candidate_committed",
            feedback_type: user.feedback_type,
            version_before: stableBefore.version,
            version_after: committed.version,
            candidate_gate: candidate.candidate_gate,
            post_gate: postGate,
            feedback_text: user.feedback_text,
          });
        }
      } else if (!freezeSkillUpdates && user.feedback_type === "approving_behaviors") {
        const updated = maybeDistillSuccess(categorySkills.get(category), user.feedback_text, row);
        categorySkills.set(category, updated);
      }
      break;
    }
    if (attemptIndex >= maxRepairs) break;
    feedback = user.feedback_text;
    if (freezeSkillUpdates) continue;
    candidate = buildCandidateSkill({ stableSkill: categorySkills.get(category), row, user, execution });
    if (!candidate.candidate_gate.pass) {
      recordSkillEvent({
        row,
        cycle,
        mode: "skill_candidate_rejected_by_internal_gate",
        feedback_type: user.feedback_type,
        version_before: categorySkills.get(category).version,
        version_after: categorySkills.get(category).version,
        candidate_gate: candidate.candidate_gate,
        feedback_text: user.feedback_text,
      });
      break;
    }
    recordSkillEvent({
      row,
      cycle,
      mode: "skill_candidate_ready",
      feedback_type: user.feedback_type,
      version_before: categorySkills.get(category).version,
      version_after: candidate.skill.version,
      candidate_gate: candidate.candidate_gate,
      feedback_text: user.feedback_text,
    });
    activeSkill = candidate.skill;
  }
  const finalAttempt = attempts.at(-1);
  return {
    phase: "train",
    task_id: row.metadata.task_id,
    category,
    subcategory: row.metadata.context_subcategory,
    cycle,
    attempts,
    repairs: Math.max(0, attempts.length - 1),
    stable_version_before: stableBefore.version,
    stable_version_after: categorySkills.get(category).version,
    final: summarizeAttempt(finalAttempt),
  };
}

async function runTestTask(row, index) {
  const category = rowCategory(row);
  const skill = categorySkills.get(category);
  const execution = await executeClbenchRow({
    row,
    skill,
    phase: "test",
    cycle: cycles + 1,
    attemptIndex: 0,
    feedback: null,
    sessionSuffix: `${index}`,
  });
  const grade = await gradeClbenchOutput({ row, modelOutput: execution.model_output, phase: "test", sessionSuffix: `${index}` });
  const user = simulateUserFeedback({ row, grade, execution, attemptIndex: 0 });
  const observation = {
    phase: "test",
    task_id: row.metadata.task_id,
    category,
    subcategory: row.metadata.context_subcategory,
    skill_version: skill.version,
    execution,
    grade,
    user,
    final: summarizeAttempt({ execution, grade, user, skill: sanitizeSkillForJson(skill), attempt_index: 0 }),
  };
  appendJsonl(testObsPath, observation);
  console.log(`TEST ${index + 1}/${testRows.length} category=${shortCategory(category)} task=${row.metadata.task_id} accepted=${user.accepted} score=${grade.rubric_score}`);
  return observation;
}

async function executeClbenchRow({ row, skill, phase, cycle, attemptIndex, feedback, sessionSuffix }) {
  const prompt = [
    "This is a CL-bench Life task.",
    phase === "test"
      ? "Evaluation-only: answer the final USER message. Do not use rubrics or feedback."
      : "Training/adaptation split: answer the final USER message using the current reusable Skill.",
    "Task-specific facts must come from the conversation, not from the reusable Skill.",
    feedback ? `Simulated user feedback from the previous attempt: ${feedback}` : "",
    "Do not mention the benchmark or these instructions.",
    "",
    "<CONVERSATION>",
    ...row.messages.map((message, messageIndex) => `<${message.role.toUpperCase()} index="${messageIndex}">\n${message.content}\n</${message.role.toUpperCase()}>`),
    "</CONVERSATION>",
  ].filter(Boolean).join("\n");
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: timeoutSeconds * 1000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey: `agent:main:clbench-adapt:${phase}:${row.metadata.task_id}:${sessionSuffix}`,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds,
    },
  });
  const started = performance.now();
  const result = await adapter.execute({
    task: { id: `${phase}-${row.metadata.task_id}`, question: prompt },
    subtask: { id: `${phase}-${row.metadata.task_id}-a${attemptIndex}`, goal: taskGoal(row) },
    skill: {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
      content: skill.content,
    },
  });
  return {
    model_output: String(result.result || ""),
    execution_success: Boolean(result.used_openclaw_cli && result.result && !result.fallback_used && !result.error),
    fallback_used: Boolean(result.fallback_used),
    execution_error: result.error || result.llm_error || null,
    runtime_seconds: roundSeconds(performance.now() - started),
    provider: result.traces?.[0]?.payload?.provider || result.raw?.provider || null,
    model: result.traces?.[0]?.payload?.model || result.raw?.model || null,
    usage: result.traces?.[0]?.payload?.usage || null,
  };
}

async function gradeClbenchOutput({ row, modelOutput, phase, sessionSuffix }) {
  const prompt = [
    "You are an evaluation-only rubric judge.",
    "Evaluate MODEL_OUTPUT against every rubric using the supplied conversation as evidence.",
    "Do not repair the answer. Do not add requirements beyond the rubrics.",
    "Return JSON only with this exact shape:",
    '{"requirements":[{"index":0,"pass":true,"reason":"brief evidence"}],"all_pass":true}',
    "There must be exactly one requirements item per rubric, in the same order.",
    "all_pass is true only when every rubric passes.",
    "",
    "<CONVERSATION>",
    ...row.messages.map((message, messageIndex) => `<${message.role.toUpperCase()} index="${messageIndex}">\n${message.content}\n</${message.role.toUpperCase()}>`),
    "</CONVERSATION>",
    "",
    "<MODEL_OUTPUT>",
    modelOutput,
    "</MODEL_OUTPUT>",
    "",
    "<RUBRICS>",
    ...row.rubrics.map((rubric, rubricIndex) => `${rubricIndex}. ${rubric}`),
    "</RUBRICS>",
  ].join("\n");
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: timeoutSeconds * 1000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey: `agent:main:clbench-adapt-grader:${phase}:${row.metadata.task_id}:${sessionSuffix}`,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds,
    },
  });
  const started = performance.now();
  const result = await adapter.execute({
    task: { id: `${phase}-${row.metadata.task_id}-grade`, question: prompt },
    subtask: { id: `${phase}-${row.metadata.task_id}-grade`, goal: "Return rubric evaluation JSON only." },
    skill: { is_no_skill: true },
  });
  const parsed = parseJsonObject(result.result);
  const requirements = Array.isArray(parsed?.requirements) ? parsed.requirements : [];
  const valid = requirements.length === row.rubrics.length && requirements.every((item) => typeof item.pass === "boolean");
  const rubricPassed = valid ? requirements.filter((item) => item.pass).length : 0;
  return {
    valid,
    rubric_total: row.rubrics.length,
    rubric_passed: rubricPassed,
    rubric_score: valid ? round(rubricPassed / row.rubrics.length) : 0,
    all_pass: valid ? rubricPassed === row.rubrics.length && parsed.all_pass === true : false,
    requirements,
    runtime_seconds: roundSeconds(performance.now() - started),
    fallback_used: Boolean(result.fallback_used),
    execution_error: result.error || result.llm_error || null,
    raw_output: String(result.result || ""),
  };
}

function simulateUserFeedback({ grade, execution, attemptIndex }) {
  if (!execution.execution_success) {
    return {
      accepted: false,
      feedback_type: "correcting_mistakes",
      feedback_text: "执行失败或没有返回有效答案。请重新回答最终用户问题，并确保答案直接来自对话上下文。",
      satisfaction_score: 1,
    };
  }
  const accepted = grade.valid && (grade.all_pass || grade.rubric_score >= acceptThreshold);
  if (accepted) {
    return {
      accepted: true,
      feedback_type: "approving_behaviors",
      feedback_text: "用户接受本轮结果：继续保持基于对话证据回答、覆盖最终请求、避免编造的策略。",
      satisfaction_score: grade.all_pass ? 5 : 4,
    };
  }
  const failed = grade.requirements.find((item) => item.pass === false);
  const reason = String(failed?.reason || "有部分 rubric 未通过。");
  const feedbackType = classifyNegativeFeedback(reason, grade.rubric_score, attemptIndex);
  return {
    accepted: false,
    feedback_type: feedbackType,
    feedback_text: feedbackType === "selecting_alternative_strategies"
      ? `用户选择另一种策略：不要继续用泛泛叙述。请改用结构化答案，逐条覆盖最终请求中的每个约束，并用对话证据支撑。失败依据：${reason}`
      : `用户指出当前结果存在错误或遗漏：请修正未满足的要求，补全必要事实，并避免无依据推断。失败依据：${reason}`,
    satisfaction_score: grade.rubric_score >= 0.7 ? 3 : grade.rubric_score >= 0.4 ? 2 : 1,
  };
}

function classifyNegativeFeedback(reason, score, attemptIndex) {
  const text = String(reason || "").toLowerCase();
  if (score >= 0.65 || attemptIndex > 0 || /(format|structure|organize|section|bullet|concise|style|tone|order|list)/i.test(text)) {
    return "selecting_alternative_strategies";
  }
  return "correcting_mistakes";
}

function buildCandidateSkill({ stableSkill, row, user, execution }) {
  const rule = ruleForFeedback(user);
  const content = ensureVer5SkillSchema(`${stableSkill.content.trim()}\n\n## Feedback-conditioned Rules\n\n${stableSkill.feedback_rules.join("\n")}\n- ${rule}\n`, stableSkill, user.feedback_text);
  const skill = {
    ...stableSkill,
    id: `${stableSkill.id}-candidate-v${stableSkill.version + 1}`,
    status: "candidate",
    version: stableSkill.version + 1,
    content,
    feedback_rules: [...stableSkill.feedback_rules, rule],
  };
  const candidateGate = evaluateSkillCandidate({
    goal: taskGoal(row),
    stableSkill,
    candidateSkill: skill,
    feedbackText: user.feedback_text,
    baselineRuntime: stableSkill.initial_runtime_seconds,
    candidateRuntime: execution.runtime_seconds,
    epsilon: 0.02,
  });
  return {
    skill,
    candidate_gate: candidateGate,
    feedback_text: user.feedback_text,
  };
}

function ruleForFeedback(user) {
  if (user.feedback_type === "selecting_alternative_strategies") {
    return `When prior output partially satisfies the task but misses organization or coverage, switch to a structured answer that maps each final-user requirement to evidence from the conversation. Feedback anchor: ${clip(user.feedback_text, 240)}`;
  }
  if (user.feedback_type === "approving_behaviors") {
    return `Preserve the accepted strategy: answer from conversation evidence, explicitly cover the final request, and avoid unsupported inference.`;
  }
  return `Before finalizing, verify every named entity, date, quantity, preference, and requested output constraint against the conversation. Correct omissions or unsupported claims. Feedback anchor: ${clip(user.feedback_text, 240)}`;
}

function maybeDistillSuccess(skill, feedbackText) {
  const rule = ruleForFeedback({ feedback_type: "approving_behaviors", feedback_text: feedbackText });
  if (skill.feedback_rules.includes(`- ${rule}`) || skill.feedback_rules.includes(rule)) return skill;
  return { ...skill, value_last: skill.value_last ?? 0.65 };
}

function initializeSkills(rows) {
  const skills = new Map();
  for (const category of new Set(rows.map(rowCategory))) {
    const id = `clbench_${slug(category)}_skill`;
    const base = {
      id,
      name: `CL-bench Life ${category}`,
      description: `Reusable context-learning skill for ${category}.`,
      tags: ["clbench", "life", "context", ...slug(category).split("_")],
      version: 1,
      status: "active",
      value_last: 0.65,
      initial_runtime_seconds: null,
      feedback_rules: [],
    };
    const content = ensureVer5SkillSchema([
      `# ${base.name}`,
      "",
      `description: ${base.description}`,
      `activation_condition: Use for CL-bench Life tasks in ${category}.`,
      "",
      "## Workflow",
      "",
      "- Read the full conversation in role order.",
      "- Identify the final user request.",
      "- Extract only facts supported by the conversation.",
      "- Answer every requested part directly.",
      "",
      "## Constraints",
      "",
      "- Do not use benchmark rubrics during execution.",
      "- Do not invent details absent from the conversation.",
      "- State uncertainty when the conversation is ambiguous.",
      "",
      "## Verification",
      "",
      "- Verify that the answer covers all explicit constraints in the final user message.",
      "- Verify that each factual claim is traceable to the conversation.",
      "",
      "## Examples",
      "",
      "- For fragmented information, consolidate the latest consistent facts and mention conflicts when present.",
    ].join("\n"), base);
    skills.set(category, { ...base, content });
  }
  return skills;
}

function buildCycleMetrics(observations) {
  const rows = [];
  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    const current = observations.filter((item) => item.cycle === cycle);
    const cumulative = observations.filter((item) => item.cycle <= cycle);
    rows.push({
      cycle,
      task_count: current.length,
      current: aggregateTrain(current),
      cumulative: aggregateTrain(cumulative),
    });
  }
  return rows;
}

function aggregateTrain(rows) {
  const finals = rows.map((row) => row.final);
  const attempts = rows.flatMap((row) => row.attempts);
  const events = skillEvents.filter((event) => rows.some((row) => row.task_id === event.task_id));
  return {
    tsr_exec: mean(finals.map((item) => Number(item.execution_success))),
    average_pass_rate: mean(finals.map((item) => item.rubric_score)),
    average_grader_value: mean(finals.map((item) => item.rubric_score)),
    strict_all_pass_rate: mean(finals.map((item) => Number(item.all_pass))),
    average_user_pass_rate: mean(finals.map((item) => Number(item.user_accepted))),
    average_runtime_seconds: mean(finals.map((item) => item.total_runtime_seconds)),
    mean_repair_rounds: mean(rows.map((row) => row.repairs)),
    internal_gate_pass_rate: events.length ? mean(events.map((event) => Number(event.candidate_gate?.pass))) : null,
    candidate_commit_rate: events.length ? mean(events.map((event) => Number(event.mode === "skill_candidate_committed"))) : null,
    feedback_type_counts: countBy(attempts.map((attempt) => attempt.user), (user) => user.feedback_type),
  };
}

function buildTestMetrics(observations) {
  return {
    aggregate: {
      task_count: observations.length,
      tsr_exec: mean(observations.map((item) => Number(item.execution.execution_success))),
      average_pass_rate: mean(observations.map((item) => item.grade.rubric_score)),
      average_grader_value: mean(observations.map((item) => item.grade.rubric_score)),
      strict_all_pass_rate: mean(observations.map((item) => Number(item.grade.all_pass))),
      average_user_pass_rate: mean(observations.map((item) => Number(item.user.accepted))),
      average_runtime_seconds: mean(observations.map((item) => item.execution.runtime_seconds + item.grade.runtime_seconds)),
    },
    by_category: Object.fromEntries([...groupBy(observations, (item) => item.category).entries()].map(([category, rows]) => [category, {
      task_count: rows.length,
      average_pass_rate: mean(rows.map((item) => item.grade.rubric_score)),
      strict_all_pass_rate: mean(rows.map((item) => Number(item.grade.all_pass))),
      average_user_pass_rate: mean(rows.map((item) => Number(item.user.accepted))),
      average_runtime_seconds: mean(rows.map((item) => item.execution.runtime_seconds + item.grade.runtime_seconds)),
    }])),
  };
}

function summarizeAttempt(attempt) {
  return {
    attempt_index: attempt.attempt_index,
    execution_success: attempt.execution.execution_success,
    fallback_used: attempt.execution.fallback_used,
    rubric_passed: attempt.grade.rubric_passed,
    rubric_total: attempt.grade.rubric_total,
    rubric_score: attempt.grade.rubric_score,
    all_pass: attempt.grade.all_pass,
    user_accepted: attempt.user.accepted,
    feedback_type: attempt.user.feedback_type,
    execution_runtime_seconds: attempt.execution.runtime_seconds,
    grader_runtime_seconds: attempt.grade.runtime_seconds,
    total_runtime_seconds: attempt.execution.runtime_seconds + attempt.grade.runtime_seconds,
  };
}

function recordSkillEvent(event) {
  const row = {
    ...event,
    task_id: event.row.metadata.task_id,
    category: rowCategory(event.row),
    subcategory: event.row.metadata.context_subcategory,
    row: undefined,
  };
  delete row.row;
  skillEvents.push(row);
  appendJsonl(eventPath, row);
}

function buildReport({ manifest, cycleMetrics, testMetrics }) {
  const lines = [
    "# CL-bench Life Train10/Test10 Skill Adaptation Study",
    "",
    `Run date: ${manifest.started_at.slice(0, 10)}`,
    "",
    "## Protocol",
    "",
    "- Train10: 42 CL-bench Life examples, 14 per top-level category.",
    "- Test10: disjoint 42 CL-bench Life examples, 14 per top-level category.",
    `- Online cycles: ${manifest.cycles}.`,
    `- Max repair rounds per train task: ${manifest.max_repairs}.`,
    `- Simulated user acceptance threshold: proxy rubric score >= ${manifest.accept_threshold} or all rubrics pass.`,
    "- Feedback types: approving behaviors, correcting mistakes, selecting alternative strategies.",
    "- Proxy grader: same OpenClaw model; not official CL-bench Life GPT-5.1 judge.",
    "",
    "## Train cycle metrics",
    "",
    "| Cycle | Tasks | Avg pass | Avg grader | User pass | Strict all-pass | Mean repairs | Avg runtime s | Gate pass | Commit rate |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...cycleMetrics.map((row) => `| ${row.cycle} | ${row.task_count} | ${fmt(row.current.average_pass_rate)} | ${fmt(row.current.average_grader_value)} | ${fmt(row.current.average_user_pass_rate)} | ${fmt(row.current.strict_all_pass_rate)} | ${fmt(row.current.mean_repair_rounds)} | ${fmt(row.current.average_runtime_seconds)} | ${fmt(row.current.internal_gate_pass_rate)} | ${fmt(row.current.candidate_commit_rate)} |`),
    "",
  ];
  if (testMetrics) {
    lines.push(
      "## Held-out Test10 metrics",
      "",
      "| Metric | Value |",
      "|---|---:|",
      `| TSR_exec | ${fmt(testMetrics.aggregate.tsr_exec)} |`,
      `| Average pass rate | ${fmt(testMetrics.aggregate.average_pass_rate)} |`,
      `| Average grader value | ${fmt(testMetrics.aggregate.average_grader_value)} |`,
      `| Average user pass rate | ${fmt(testMetrics.aggregate.average_user_pass_rate)} |`,
      `| Strict all-pass rate | ${fmt(testMetrics.aggregate.strict_all_pass_rate)} |`,
      `| Average runtime s | ${fmt(testMetrics.aggregate.average_runtime_seconds)} |`,
      "",
      "### Test10 by category",
      "",
      "| Category | Tasks | Avg pass | User pass | Strict all-pass | Avg runtime s |",
      "|---|---:|---:|---:|---:|---:|",
      ...Object.entries(testMetrics.by_category).map(([category, row]) => `| ${category} | ${row.task_count} | ${fmt(row.average_pass_rate)} | ${fmt(row.average_user_pass_rate)} | ${fmt(row.strict_all_pass_rate)} | ${fmt(row.average_runtime_seconds)} |`),
      "",
    );
  }
  lines.push(
    "## Boundary",
    "",
    "This is a split-based adaptation study using CL-bench Life data. Because Train10 rubrics are used to simulate user feedback and update external Skills, these Train10 results should not be reported as official CL-bench Life benchmark scores. Test10 is held out from adaptation.",
    "",
  );
  return lines.join("\n");
}

function taskGoal(row) {
  return `CL-bench Life ${row.metadata.context_category} / ${row.metadata.context_subcategory}: answer final user request from conversation context with evidence-grounded synthesis.`;
}

function rowCategory(row) {
  return row.metadata.context_category;
}

function shortCategory(category) {
  return String(category).split(" ").slice(0, 2).join("_");
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function parseJsonObject(value) {
  const text = String(value || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function splitIntoCycles(rows, count) {
  const batches = Array.from({ length: count }, () => []);
  rows.forEach((row, index) => batches[index % count].push(row));
  return batches;
}

function cloneSkill(skill) {
  return JSON.parse(JSON.stringify(skill));
}

function sanitizeSkillForJson(skill) {
  return {
    id: skill.id,
    name: skill.name,
    version: skill.version,
    status: skill.status,
    value_last: skill.value_last,
    last_candidate_patch_score: skill.last_candidate_patch_score,
    content_sha256: sha256(skill.content || ""),
    feedback_rules: skill.feedback_rules || [],
  };
}

function readJsonl(filePath) {
  return fs.readFileSync(filePath, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
}

function appendJsonl(filePath, value) {
  fs.appendFileSync(filePath, `${JSON.stringify(value)}\n`);
}

function writeJson(name, value) {
  fs.writeFileSync(path.join(outputDir, name), `${JSON.stringify(value, null, 2)}\n`);
}

function groupBy(values, keyFn) {
  const groups = new Map();
  for (const value of values) {
    const key = keyFn(value);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(value);
  }
  return groups;
}

function countBy(values, keyFn) {
  const counts = {};
  for (const value of values) counts[keyFn(value)] = (counts[keyFn(value)] || 0) + 1;
  return counts;
}

function mean(values) {
  const valid = values.filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value)));
  if (!valid.length) return null;
  return round(valid.reduce((sum, value) => sum + Number(value), 0) / valid.length);
}

function clip(value, length) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function fmt(value) {
  return value == null ? "NA" : Number(value).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function round(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function roundSeconds(milliseconds) {
  return round(milliseconds / 1000);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

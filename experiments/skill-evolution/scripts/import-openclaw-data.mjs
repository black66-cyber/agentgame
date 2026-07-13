#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = path.resolve(readArg("data") || "server/data");
const outputPath = path.resolve(readArg("output") || "/tmp/openclaw-historical-observations.jsonl");
const experimentId = readArg("experiment-id") || "openclaw-historical-pilot";
const arm = readArg("arm") || "historical_uncontrolled";
const replicate = positiveInteger(readArg("replicate"), 1);
const split = readArg("split") || (arm === "historical_uncontrolled" ? "historical" : "online_seen");
const roundSize = positiveInteger(readArg("round-size"), 1);
const collections = Object.fromEntries([
  "tasks",
  "subtasks",
  "executions",
  "feedback",
  "final_evaluations",
  "skill_snapshots",
  "traces",
  "skills",
].map((name) => [name, readCollection(name)]));

const taskOrder = [...collections.tasks].sort((a, b) => timeValue(a.created_at) - timeValue(b.created_at));
const taskIndex = new Map(taskOrder.map((task, index) => [task.id, index + 1]));
const roundIndex = new Map(taskOrder.map((task, index) => [task.id, Math.floor(index / roundSize) + 1]));
const feedbackByExecution = groupBy(collections.feedback.filter((item) => item.execution_id), (item) => item.execution_id);
const tracesByExecution = groupBy(collections.traces, (item) => item.execution_id);
const executionsBySubtask = groupBy(collections.executions, (item) => item.subtask_id);
const finalById = new Map(collections.final_evaluations.map((item) => [item.id, item]));
const skillById = new Map(collections.skills.map((item) => [item.id, item]));
const subtaskById = new Map(collections.subtasks.map((item) => [item.id, item]));
const taskById = new Map(collections.tasks.map((item) => [item.id, item]));
const observations = [];

for (const [subtaskId, attempts] of executionsBySubtask) {
  const subtask = subtaskById.get(subtaskId);
  const task = subtask ? taskById.get(subtask.task_id) : null;
  if (!subtask || !task) continue;
  const ordered = [...attempts].sort((a, b) => timeValue(a.started_at) - timeValue(b.started_at));
  ordered.forEach((execution, index) => {
    const attemptIndex = index + 1;
    const feedback = latest(feedbackByExecution.get(execution.id) || []);
    const traces = tracesByExecution.get(execution.id) || [];
    const selection = selectionAt(subtask, execution.started_at, attemptIndex);
    const recommended = selection?.recommended_skill_ids || subtask.candidate_skill_ids || [];
    const selectedSkillId = execution.skill_id || selection?.selected_skill_id || null;
    const snapshot = snapshotAt(task.id, selectedSkillId, execution.started_at);
    const skill = selectedSkillId ? skillById.get(selectedSkillId) : null;
    const finalEvaluation = task.final_evaluation_id ? finalById.get(task.final_evaluation_id) : null;
    const runtimeSeconds = durationSeconds(execution.started_at, execution.ended_at);
    const fallback = traces.some((trace) => (
      trace.payload?.fallback === true
      || /\bfallback\b|本地 fallback|执行器未配置/i.test(`${trace.action || ""} ${trace.thinking_summary || ""}`)
    ));
    const resultValid = typeof execution.result === "string" && execution.result.trim().length > 0;
    const executionSuccess = execution.execution_success ?? (
      execution.status === "completed"
      && resultValid
      && !execution.error
      && !fallback
    );
    const selectedRank = selectedSkillId ? recommended.indexOf(selectedSkillId) + 1 : null;
    const isLastTaskAttempt = index === ordered.length - 1 && subtask.index === Math.max(...(task.subtask_ids || []).map((id) => subtaskById.get(id)?.index || 0));
    observations.push({
      schema_version: "1.0",
      experiment_id: experimentId,
      arm,
      replicate,
      round_index: roundIndex.get(task.id) || 1,
      split,
      task_index: taskIndex.get(task.id) || null,
      task_id: task.id,
      benchmark_task_id: null,
      subtask_id: subtask.id,
      subtask_index: subtask.index || null,
      attempt_index: attemptIndex,
      execution_id: execution.id,
      feedback_id: feedback?.id || null,
      execution_success: Boolean(executionSuccess),
      accepted: Boolean(feedback?.accepted),
      repair_triggered: feedback ? !feedback.accepted : false,
      runtime_seconds: runtimeSeconds ?? 0,
      task_wall_time_seconds: isLastTaskAttempt && finalEvaluation
        ? durationSeconds(task.created_at, finalEvaluation.created_at)
        : null,
      grader_score: finiteOrNull(feedback?.grader_score ?? feedback?.value_gate?.M),
      satisfaction_score: finiteOrNull(feedback?.satisfaction_score) ?? satisfaction(feedback?.rating),
      failure_reason: execution.error || (fallback ? "fallback_execution" : feedback ? feedback.classification : "missing_feedback"),
      recommended_skill_ids: recommended,
      system_top1_skill_id: recommended[0] || null,
      selected_skill_id: selectedSkillId,
      selected_skill_rank: selectedRank > 0 ? selectedRank : null,
      skill_version: execution.skill_version || selection?.skill_version || snapshot?.skill_version || skill?.version || null,
      skill_content_hash: snapshot?.content ? sha256(snapshot.content) : null,
      evaluation_only: Boolean(feedback?.evaluation_only),
      task_final_accepted: isLastTaskAttempt ? (finalEvaluation?.accepted ?? null) : null,
      started_at: execution.started_at || null,
      ended_at: execution.ended_at || null,
      metadata: {
        imported_from: dataDir,
        execution_status: execution.status,
        fallback_detected: fallback,
        recommendation_history_available: Boolean(selection),
      },
    });
  });
}

observations.sort((a, b) => a.round_index - b.round_index || (a.subtask_index || 0) - (b.subtask_index || 0) || a.attempt_index - b.attempt_index);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${observations.map((row) => JSON.stringify(row)).join("\n")}\n`);
console.log(`Imported ${observations.length} historical observations to ${outputPath}`);
if (arm === "historical_uncontrolled") {
  console.log("Warning: historical_uncontrolled data is a pilot audit, not a causal evolution experiment.");
}

function selectionAt(subtask, startedAt, attemptIndex) {
  const log = Array.isArray(subtask.skill_selection_log) ? subtask.skill_selection_log : [];
  if (!log.length) return null;
  const before = log.filter((item) => timeValue(item.selected_at) <= timeValue(startedAt));
  return before.at(-1) || log[attemptIndex - 1] || log.at(-1);
}

function snapshotAt(taskId, skillId, startedAt) {
  if (!skillId) return null;
  const matches = collections.skill_snapshots
    .filter((item) => item.task_id === taskId && item.skill_id === skillId && timeValue(item.created_at) <= timeValue(startedAt))
    .sort((a, b) => timeValue(a.created_at) - timeValue(b.created_at));
  return matches.at(-1) || null;
}

function latest(items) {
  return [...items].sort((a, b) => timeValue(a.created_at) - timeValue(b.created_at)).at(-1) || null;
}

function groupBy(items, keyFn) {
  const result = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(item);
  }
  return result;
}

function readCollection(name) {
  const file = path.join(dataDir, `${name}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

function durationSeconds(start, end) {
  const startValue = timeValue(start);
  const endValue = timeValue(end);
  if (!startValue || !endValue || endValue < startValue) return null;
  return Math.round(((endValue - startValue) / 1000) * 1000) / 1000;
}

function timeValue(value) {
  const parsed = Date.parse(value || "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

function satisfaction(rating) {
  if (rating === "good") return 5;
  if (rating === "normal") return 3;
  if (rating === "bad") return 1;
  return null;
}

function finiteOrNull(value) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(number) ? null : number;
}

function sha256(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

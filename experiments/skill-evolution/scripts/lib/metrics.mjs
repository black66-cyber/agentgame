const Z_95 = 1.959963984540054;

export const METRIC_NAMES = [
  "tsr_exec",
  "ar_final",
  "rar",
  "rpr_all",
  "rpr_triggered",
  "t_exec",
  "t_repair_round",
  "t_task",
  "ssa_top1",
  "mr_skill",
  "d_skill",
  "user_satisfaction",
  "grader_score",
  "task_tsr_strict",
  "task_ar_strict",
];

export function parseJsonl(text, source = "observations.jsonl") {
  const rows = [];
  String(text || "").split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      throw new Error(`${source}:${index + 1}: invalid JSON: ${error.message}`);
    }
    rows.push(normalizeObservation(row, `${source}:${index + 1}`));
  });
  if (!rows.length) throw new Error(`${source}: no observations found`);
  return rows;
}

export function normalizeObservation(row, location = "observation") {
  const requiredStrings = ["experiment_id", "arm", "split", "task_id", "subtask_id"];
  for (const key of requiredStrings) {
    if (typeof row[key] !== "string" || !row[key]) throw new Error(`${location}: ${key} must be a non-empty string`);
  }
  const requiredPositiveIntegers = ["replicate", "round_index", "attempt_index"];
  for (const key of requiredPositiveIntegers) {
    if (!Number.isInteger(Number(row[key])) || Number(row[key]) < 1) throw new Error(`${location}: ${key} must be a positive integer`);
  }
  if (typeof row.execution_success !== "boolean") throw new Error(`${location}: execution_success must be boolean`);
  if (typeof row.accepted !== "boolean") throw new Error(`${location}: accepted must be boolean`);
  if (!Number.isFinite(Number(row.runtime_seconds)) || Number(row.runtime_seconds) < 0) {
    throw new Error(`${location}: runtime_seconds must be a non-negative number`);
  }
  return {
    schema_version: row.schema_version || "1.0",
    ...row,
    replicate: Number(row.replicate),
    round_index: Number(row.round_index),
    task_index: finiteOrNull(row.task_index),
    subtask_index: finiteOrNull(row.subtask_index),
    attempt_index: Number(row.attempt_index),
    runtime_seconds: Number(row.runtime_seconds),
    task_wall_time_seconds: finiteOrNull(row.task_wall_time_seconds),
    grader_score: finiteOrNull(row.grader_score),
    satisfaction_score: finiteOrNull(row.satisfaction_score),
    selected_skill_rank: finiteOrNull(row.selected_skill_rank),
    skill_version: finiteOrNull(row.skill_version),
    repair_triggered: Boolean(row.repair_triggered),
    evaluation_only: Boolean(row.evaluation_only),
    recommended_skill_ids: Array.isArray(row.recommended_skill_ids) ? row.recommended_skill_ids : [],
  };
}

export function aggregateObservations(observations, groupKeys = ["arm", "split", "round_index"]) {
  const groups = groupBy(observations, (row) => groupKeys.map((key) => String(row[key])).join("\u0000"));
  return [...groups.values()].map((group) => aggregateGroup(group, groupKeys)).sort(compareRows(groupKeys));
}

export function aggregateGroup(observations, groupKeys = ["arm", "split", "round_index"]) {
  if (!observations.length) throw new Error("cannot aggregate an empty observation group");
  const dimensions = Object.fromEntries(groupKeys.map((key) => [key, observations[0][key]]));
  const subtasks = [...groupBy(observations, subtaskKey).values()].map(summarizeSubtask);
  const tasks = [...groupBy(subtasks, (item) => item.task_key).values()].map(summarizeTask);
  const allRuntimes = observations.map((row) => row.runtime_seconds);
  const repairRuntimes = observations.filter((row) => row.attempt_index >= 2).map((row) => row.runtime_seconds);
  const triggered = subtasks.filter((item) => item.repair_triggered);
  const skillChoices = observations.filter((row) => row.system_top1_skill_id && row.selected_skill_id && row.selected_skill_rank != null);
  const satisfaction = subtasks.map((item) => item.satisfaction_score).filter(isFiniteNumber);
  const graderScores = subtasks.map((item) => item.grader_score).filter(isFiniteNumber);
  const taskTimes = tasks.map((item) => item.wall_time_seconds).filter(isFiniteNumber);
  const top1Hits = skillChoices.map((row) => row.system_top1_skill_id === row.selected_skill_id ? 1 : 0);

  return {
    ...dimensions,
    experiment_id: observations[0].experiment_id,
    observation_count: observations.length,
    subtask_count: subtasks.length,
    task_count: tasks.length,
    repair_triggered_count: triggered.length,
    tsr_exec: rateMetric(subtasks.filter((item) => item.execution_success).length, subtasks.length),
    ar_final: rateMetric(subtasks.filter((item) => item.accepted).length, subtasks.length),
    rar: rateMetric(triggered.filter((item) => item.accepted).length, triggered.length),
    rpr_all: meanMetric(subtasks.map((item) => item.repair_rounds), { min: 0 }),
    rpr_triggered: meanMetric(triggered.map((item) => item.repair_rounds), { min: 0 }),
    t_exec: meanMetric(allRuntimes, { min: 0 }),
    t_repair_round: meanMetric(repairRuntimes, { min: 0 }),
    t_task: meanMetric(taskTimes, { min: 0 }),
    ssa_top1: rateMetric(top1Hits.reduce(sum, 0), top1Hits.length),
    mr_skill: meanMetric(skillChoices.map((row) => row.selected_skill_rank), { min: 1 }),
    d_skill: rateMetric(top1Hits.length - top1Hits.reduce(sum, 0), top1Hits.length),
    user_satisfaction: meanMetric(satisfaction, { min: 1, max: 5 }),
    grader_score: meanMetric(graderScores, { min: 0, max: 1 }),
    task_tsr_strict: rateMetric(tasks.filter((item) => item.execution_success).length, tasks.length),
    task_ar_strict: rateMetric(tasks.filter((item) => item.accepted).length, tasks.length),
  };
}

export function flattenMetricRow(row) {
  const flat = {};
  for (const [key, value] of Object.entries(row)) {
    if (!value || typeof value !== "object" || Array.isArray(value) || !("value" in value)) {
      flat[key] = value;
      continue;
    }
    flat[key] = value.value;
    flat[`${key}_ci_low`] = value.ci_low;
    flat[`${key}_ci_high`] = value.ci_high;
    flat[`${key}_n`] = value.n;
  }
  return flat;
}

export function linearSlope(points) {
  const clean = points.filter((point) => isFiniteNumber(point.x) && isFiniteNumber(point.y));
  if (clean.length < 2) return null;
  const xMean = clean.map((point) => point.x).reduce(sum, 0) / clean.length;
  const yMean = clean.map((point) => point.y).reduce(sum, 0) / clean.length;
  const numerator = clean.reduce((total, point) => total + (point.x - xMean) * (point.y - yMean), 0);
  const denominator = clean.reduce((total, point) => total + ((point.x - xMean) ** 2), 0);
  return denominator ? numerator / denominator : null;
}

export function meanMetric(values, bounds = {}) {
  const clean = values.filter(isFiniteNumber).map(Number);
  if (!clean.length) return emptyMetric();
  const value = clean.reduce(sum, 0) / clean.length;
  if (clean.length === 1) return roundedMetric(value, value, value, 1);
  const variance = clean.reduce((total, item) => total + ((item - value) ** 2), 0) / (clean.length - 1);
  const margin = Z_95 * Math.sqrt(variance / clean.length);
  const low = bounds.min == null ? value - margin : Math.max(bounds.min, value - margin);
  const high = bounds.max == null ? value + margin : Math.min(bounds.max, value + margin);
  return roundedMetric(value, low, high, clean.length);
}

export function rateMetric(successes, total) {
  if (!total) return emptyMetric();
  const p = successes / total;
  const z2 = Z_95 ** 2;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin = (Z_95 / denominator) * Math.sqrt((p * (1 - p) / total) + (z2 / (4 * total ** 2)));
  return roundedMetric(p, Math.max(0, center - margin), Math.min(1, center + margin), total, successes);
}

function summarizeSubtask(attempts) {
  const ordered = [...attempts].sort((a, b) => a.attempt_index - b.attempt_index || timeValue(a.started_at) - timeValue(b.started_at));
  const final = ordered.at(-1);
  const maxAttempt = Math.max(...ordered.map((row) => row.attempt_index));
  return {
    task_key: taskKey(final),
    execution_success: final.execution_success,
    accepted: final.accepted,
    repair_triggered: maxAttempt > 1 || ordered.some((row) => row.repair_triggered),
    repair_rounds: Math.max(0, maxAttempt - 1),
    satisfaction_score: final.satisfaction_score,
    grader_score: final.grader_score,
    runtime_seconds: ordered.reduce((total, row) => total + row.runtime_seconds, 0),
    explicit_task_wall_time_seconds: [...ordered].reverse().find((row) => row.task_wall_time_seconds != null)?.task_wall_time_seconds ?? null,
    task_final_accepted: [...ordered].reverse().find((row) => row.task_final_accepted != null)?.task_final_accepted ?? null,
  };
}

function summarizeTask(subtasks) {
  const explicitTimes = subtasks.map((item) => item.explicit_task_wall_time_seconds).filter(isFiniteNumber);
  const explicitAcceptance = subtasks.map((item) => item.task_final_accepted).filter((value) => typeof value === "boolean");
  return {
    execution_success: subtasks.every((item) => item.execution_success),
    accepted: subtasks.every((item) => item.accepted) && !explicitAcceptance.includes(false),
    wall_time_seconds: explicitTimes.length ? Math.max(...explicitTimes) : subtasks.reduce((total, item) => total + item.runtime_seconds, 0),
  };
}

function roundedMetric(value, low, high, n, successes = null) {
  return {
    value: round(value),
    ci_low: round(low),
    ci_high: round(high),
    n,
    ...(successes == null ? {} : { successes }),
  };
}

function emptyMetric() {
  return { value: null, ci_low: null, ci_high: null, n: 0 };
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

function compareRows(keys) {
  return (left, right) => {
    for (const key of keys) {
      const a = left[key];
      const b = right[key];
      if (a === b) continue;
      if (typeof a === "number" && typeof b === "number") return a - b;
      return String(a).localeCompare(String(b));
    }
    return 0;
  };
}

function taskKey(row) {
  return [row.experiment_id, row.arm, row.replicate, row.round_index, row.split, row.task_id].join("\u0001");
}

function subtaskKey(row) {
  return `${taskKey(row)}\u0001${row.subtask_id}`;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isFiniteNumber(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

function sum(total, value) {
  return total + value;
}

function timeValue(value) {
  const parsed = Date.parse(value || "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

function round(value) {
  return value == null || !Number.isFinite(value) ? null : Math.round(value * 10000) / 10000;
}

import assert from "node:assert/strict";
import test from "node:test";
import { aggregateGroup, linearSlope, meanMetric, parseJsonl, rateMetric } from "../scripts/lib/metrics.mjs";

test("computes TSR, corrected AR, repair metrics, time, and skill selection", () => {
  const rows = [
    observation({ task_id: "task-1", subtask_id: "s1", attempt_index: 1, execution_success: true, accepted: true, runtime_seconds: 10, satisfaction_score: 5 }),
    observation({ task_id: "task-1", subtask_id: "s2", attempt_index: 1, execution_success: false, accepted: false, repair_triggered: true, runtime_seconds: 12, satisfaction_score: 1 }),
    observation({ task_id: "task-1", subtask_id: "s2", attempt_index: 2, execution_success: true, accepted: true, runtime_seconds: 8, satisfaction_score: 4 }),
    observation({ task_id: "task-2", subtask_id: "s3", attempt_index: 1, execution_success: true, accepted: false, runtime_seconds: 20, satisfaction_score: 2, selected_skill_id: "skill-b", selected_skill_rank: 2 }),
  ];
  const result = aggregateGroup(rows);

  assert.equal(result.subtask_count, 3);
  assert.equal(result.tsr_exec.value, 1);
  assert.equal(result.ar_final.value, 0.6667);
  assert.equal(result.rar.value, 1);
  assert.equal(result.rpr_all.value, 0.3333);
  assert.equal(result.rpr_triggered.value, 1);
  assert.equal(result.t_exec.value, 12.5);
  assert.equal(result.t_repair_round.value, 8);
  assert.equal(result.ssa_top1.value, 0.75);
  assert.equal(result.mr_skill.value, 1.25);
  assert.equal(result.d_skill.value, 0.25);
  assert.equal(result.user_satisfaction.value, 3.6667);
  assert.equal(result.task_tsr_strict.value, 1);
  assert.equal(result.task_ar_strict.value, 0.5);
});

test("returns null conditional metrics when no repair or skill selection exists", () => {
  const row = observation({
    accepted: true,
    recommended_skill_ids: [],
    system_top1_skill_id: null,
    selected_skill_id: null,
    selected_skill_rank: null,
  });
  const result = aggregateGroup([row]);
  assert.equal(result.rar.value, null);
  assert.equal(result.rpr_triggered.value, null);
  assert.equal(result.t_repair_round.value, null);
  assert.equal(result.ssa_top1.value, null);
  assert.equal(result.mr_skill.value, null);
});

test("does not coerce missing satisfaction and grader scores to zero", () => {
  const result = aggregateGroup([observation({ accepted: true, satisfaction_score: null, grader_score: null })]);
  assert.equal(result.user_satisfaction.value, null);
  assert.equal(result.grader_score.value, null);
});

test("rate metric uses bounded Wilson interval", () => {
  const metric = rateMetric(1, 2);
  assert.equal(metric.value, 0.5);
  assert.ok(metric.ci_low >= 0);
  assert.ok(metric.ci_high <= 1);
  assert.ok(metric.ci_low < metric.value);
  assert.ok(metric.ci_high > metric.value);
});

test("mean metric and linear slope handle small samples", () => {
  assert.deepEqual(meanMetric([]), { value: null, ci_low: null, ci_high: null, n: 0 });
  assert.equal(meanMetric([5]).value, 5);
  assert.equal(linearSlope([{ x: 1, y: 2 }, { x: 2, y: 4 }, { x: 3, y: 6 }]), 2);
});

test("JSONL parser reports exact bad line", () => {
  assert.throws(() => parseJsonl(`${JSON.stringify(observation())}\n{bad}`, "fixture.jsonl"), /fixture\.jsonl:2/);
});

function observation(patch = {}) {
  return {
    schema_version: "1.0",
    experiment_id: "test",
    arm: "evolution",
    replicate: 1,
    round_index: 1,
    split: "online_seen",
    task_id: "task-1",
    subtask_id: "s1",
    attempt_index: 1,
    execution_success: true,
    accepted: false,
    repair_triggered: false,
    runtime_seconds: 10,
    satisfaction_score: null,
    grader_score: null,
    recommended_skill_ids: ["skill-a", "skill-b"],
    system_top1_skill_id: "skill-a",
    selected_skill_id: "skill-a",
    selected_skill_rank: 1,
    ...patch,
  };
}

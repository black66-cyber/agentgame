import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractOpenClawCliText } from "../../../server/adapters/openclaw.adapter.js";
import { createExecution } from "../../../server/models/execution.model.js";
import { createSkill } from "../../../server/models/skill.model.js";
import { JsonRepository } from "../../../server/repositories/json.repository.js";
import { ExecuteService } from "../../../server/services/runtime/execute.service.js";
import { RecommendService } from "../../../server/services/runtime/recommend.service.js";
import { SessionService } from "../../../server/services/session/session.service.js";
import { TraceService } from "../../../server/services/trace/trace.service.js";

test("OpenClaw CLI text extractor supports nested and top-level JSON envelopes", () => {
  const nested = {
    result: {
      payloads: [{ text: "nested answer" }],
      meta: { finalAssistantVisibleText: "nested fallback" },
    },
  };
  const topLevel = {
    payloads: [{ text: "top-level answer" }],
    meta: { finalAssistantVisibleText: "top-level fallback" },
  };

  assert.equal(extractOpenClawCliText(nested), "nested answer");
  assert.equal(extractOpenClawCliText(topLevel), "top-level answer");
  assert.equal(extractOpenClawCliText({ meta: { finalAssistantVisibleText: "meta answer" } }), "meta answer");
});

test("skill selection freezes rank and skill version at selection time", () => {
  const fixture = createFixture();
  const session = new SessionService({ repo: fixture.repo, recommendService: fixture.recommendService });
  const selected = session.selectSkill(fixture.subtask.id, fixture.skill.id);

  assert.equal(selected.selected_skill_id, fixture.skill.id);
  assert.equal(selected.selected_skill_version, 3);
  assert.equal(selected.skill_selection_log.length, 1);
  assert.equal(selected.skill_selection_log[0].system_top1_skill_id, fixture.skill.id);
  assert.equal(selected.skill_selection_log[0].selected_skill_rank, 1);
  assert.equal(selected.skill_selection_log[0].skill_version, 3);
});

test("frozen arm records feedback without changing skill content, version, or metrics", async () => {
  const fixture = createFixture();
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: fixture.skill.id,
    execution_id: fixture.execution.id,
    status: "waiting_feedback",
  });
  const traceService = new TraceService({
    repo: fixture.repo,
    recommendService: fixture.recommendService,
    evolutionEnabled: false,
  });
  const before = fixture.repo.get("skills", fixture.skill.id);
  const result = await traceService.submitFeedback(fixture.subtask.id, {
    rating: "bad",
    accepted: false,
    checkpoint_status: "not_ready",
    checkpoint_reasons: ["format mismatch"],
    refinement_instructions: "Return exact JSON.",
  });
  const after = fixture.repo.get("skills", fixture.skill.id);

  assert.equal(result.evolution_applied, false);
  assert.equal(result.skill_update.mode, "evolution_skipped");
  assert.equal(result.feedback.evolution_applied, false);
  assert.equal(result.subtask.status, "skill_selection");
  assert.equal(after.content, before.content);
  assert.equal(after.version, before.version);
  assert.equal(after.usage_count, before.usage_count);
});

test("evaluation-only feedback skips evolution even when the arm allows it", async () => {
  const fixture = createFixture();
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: fixture.skill.id,
    execution_id: fixture.execution.id,
    status: "waiting_feedback",
  });
  const traceService = new TraceService({
    repo: fixture.repo,
    recommendService: fixture.recommendService,
    evolutionEnabled: true,
  });
  const before = fixture.repo.get("skills", fixture.skill.id);
  const result = await traceService.submitFeedback(fixture.subtask.id, {
    rating: "good",
    accepted: true,
    checkpoint_status: "ready",
    evaluation_only: true,
    satisfaction_score: 5,
    grader_score: 0.96,
    persona_decision: { grader_score: 0.96, accept_threshold: 0.9 },
    comment: "结构清晰且目标准确。",
  });
  const after = fixture.repo.get("skills", fixture.skill.id);

  assert.equal(result.evolution_applied, false);
  assert.equal(result.feedback.evaluation_only, true);
  assert.equal(result.feedback.satisfaction_score, 5);
  assert.equal(result.feedback.grader_score, 0.96);
  assert.equal(result.subtask.status, "completed");
  assert.equal(after.content, before.content);
  assert.equal(after.version, before.version);
});

test("fallback result remains visible but is not counted as execution success", () => {
  const fixture = createFixture();
  const eventBus = { publish() {} };
  const executeService = new ExecuteService({ repo: fixture.repo, eventBus });
  executeService.completeExecution(
    fixture.execution.id,
    fixture.subtask,
    fixture.skill,
    [],
    [],
    { result: "Fallback answer", traces: [{ payload: { fallback: true } }], fallback_used: true },
  );
  const execution = fixture.repo.get("executions", fixture.execution.id);

  assert.equal(execution.status, "completed");
  assert.equal(execution.result_valid, true);
  assert.equal(execution.fallback_used, true);
  assert.equal(execution.execution_success, false);
});

test("candidate Skill stays isolated until accepted, then commits exact validated feedback rules", async () => {
  const fixture = createFixture();
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: fixture.skill.id,
    execution_id: fixture.execution.id,
    status: "waiting_feedback",
  });
  const traceService = new TraceService({
    repo: fixture.repo,
    recommendService: fixture.recommendService,
    evolutionEnabled: true,
    valueGate: { delta: 2 },
  });
  const exactRule = "因新增会议上限未入选的请求，其 reason 必须使用 daily_cap。";
  const rejected = await traceService.submitFeedback(fixture.subtask.id, {
    rating: "bad",
    accepted: false,
    checkpoint_status: "not_ready",
    checkpoint_reasons: ["unscheduled_reason"],
    comment: exactRule,
    refinement_instructions: exactRule,
  });

  const stableAfterReject = fixture.repo.get("skills", fixture.skill.id);
  const candidate = fixture.repo.get("skills", rejected.skill_update.candidate_skill_id);
  assert.doesNotMatch(stableAfterReject.content, /daily_cap/);
  assert.equal(stableAfterReject.version, fixture.skill.version);
  assert.equal(stableAfterReject.algorithm_metadata.schema_migrated_to, "ver5_skill_schema_v1");
  assert.equal(candidate.status, "candidate");
  assert.equal(candidate.algorithm_metadata.candidate_gate.pass, true);
  const acceptedExecution = fixture.repo.upsert("executions", {
    ...createExecution({
      taskId: fixture.task.id,
      subtaskId: fixture.subtask.id,
      skillId: candidate.id,
      skillVersion: candidate.version,
      recommendedSkillIds: [candidate.id],
      systemTop1SkillId: candidate.id,
      selectedSkillRank: 1,
    }),
    id: "execution-accepted",
    status: "completed",
    started_at: "2026-06-01T00:00:20.000Z",
    ended_at: "2026-06-01T00:00:30.000Z",
    result: "accepted result",
  });
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: candidate.id,
    execution_id: acceptedExecution.id,
    status: "waiting_feedback",
    result: acceptedExecution.result,
    user_answer: acceptedExecution.result,
  });
  await traceService.submitFeedback(fixture.subtask.id, {
    rating: "good",
    accepted: true,
    checkpoint_status: "ready",
    comment: "缺失值规则已正确执行。",
  });
  const consolidated = fixture.repo.get("skills", fixture.skill.id);

  assert.match(consolidated.content, /因新增会议上限未入选的请求，其 reason 必须使用 daily_cap。/);
  assert.doesNotMatch(consolidated.content, /OPENCLAW_PATCH_START/);
  assert.equal(fixture.repo.get("skills", candidate.id).status, "accepted_candidate");
  assert.equal(fixture.repo.get("skills", candidate.id).algorithm_metadata.post_execution_gate.runtime_observed, true);
});

test("accepted candidate is not committed when measured runtime fails the post-execution gate", async () => {
  const fixture = createFixture();
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: fixture.skill.id,
    execution_id: fixture.execution.id,
    status: "waiting_feedback",
  });
  const traceService = new TraceService({
    repo: fixture.repo,
    recommendService: fixture.recommendService,
    evolutionEnabled: true,
    valueGate: { delta: 2 },
  });
  const exactRule = "因新增会议上限未入选的请求，其 reason 必须使用 daily_cap。";
  const rejected = await traceService.submitFeedback(fixture.subtask.id, {
    rating: "bad",
    accepted: false,
    checkpoint_status: "not_ready",
    comment: exactRule,
    refinement_instructions: exactRule,
  });
  const candidate = fixture.repo.get("skills", rejected.skill_update.candidate_skill_id);
  assert.equal(candidate.algorithm_metadata.candidate_gate.pass, true);

  const slowExecution = fixture.repo.upsert("executions", {
    ...createExecution({
      taskId: fixture.task.id,
      subtaskId: fixture.subtask.id,
      skillId: candidate.id,
      skillVersion: candidate.version,
      recommendedSkillIds: [candidate.id],
      systemTop1SkillId: candidate.id,
      selectedSkillRank: 1,
    }),
    id: "execution-slow-candidate",
    status: "completed",
    started_at: "2026-06-01T00:01:00.000Z",
    ended_at: "2026-06-01T00:11:00.000Z",
    result: "accepted but much slower result",
  });
  fixture.repo.update("subtasks", fixture.subtask.id, {
    selected_skill_id: candidate.id,
    execution_id: slowExecution.id,
    status: "waiting_feedback",
    result: slowExecution.result,
    user_answer: slowExecution.result,
  });
  const accepted = await traceService.submitFeedback(fixture.subtask.id, {
    rating: "good",
    accepted: true,
    checkpoint_status: "ready",
    comment: "结果正确，但执行明显变慢。",
  });

  assert.equal(accepted.skill_update.mode, "skill_candidate_rejected_after_execution");
  assert.equal(fixture.repo.get("skills", candidate.id).status, "rejected_candidate");
  assert.doesNotMatch(fixture.repo.get("skills", fixture.skill.id).content, /daily_cap/);
  assert.ok(fixture.repo.list("skill_failure_pool").some((item) => item.diagnostics.includes("post_execution_value_gate_failed")));
});

function createFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-evolution-test-"));
  const repo = new JsonRepository(path.join(root, "data"));
  const task = repo.upsert("tasks", {
    id: "task-1",
    question: "Optimize a calendar schedule with hard constraints",
    status: "running",
    subtask_ids: ["subtask-1"],
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
  });
  const skill = repo.upsert("skills", createSkill({
    id: "skill-calendar",
    name: "Calendar Scheduling",
    description: "Optimize calendar schedules and preserve hard constraints.",
    tags: ["calendar", "schedule"],
    version: 3,
    scope: "task",
    taskId: task.id,
    content: "# Calendar Scheduling\n\nPreserve all hard constraints.\n",
  }));
  const subtask = repo.upsert("subtasks", {
    id: "subtask-1",
    task_id: task.id,
    index: 1,
    goal: "Optimize the calendar schedule",
    status: "skill_selection",
    candidate_skill_ids: [skill.id],
    selected_skill_id: null,
    selected_skill_version: null,
    skill_selection_log: [],
    execution_id: null,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
  });
  const execution = repo.upsert("executions", {
    ...createExecution({
      taskId: task.id,
      subtaskId: subtask.id,
      skillId: skill.id,
      skillVersion: skill.version,
      recommendedSkillIds: [skill.id],
      systemTop1SkillId: skill.id,
      selectedSkillRank: 1,
    }),
    id: "execution-1",
    status: "completed",
    started_at: "2026-06-01T00:00:00.000Z",
    ended_at: "2026-06-01T00:00:10.000Z",
    result: "Scheduled result",
  });
  const recommendService = new RecommendService({
    repo,
    skillsDir: path.join(root, "skills"),
    cacheDir: path.join(root, "cache"),
  });
  return { root, repo, task, subtask, skill, execution, recommendService };
}

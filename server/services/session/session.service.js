import { createTask } from "../../models/task.model.js";
import { createSubtask } from "../../models/subtask.model.js";
import { nowIso } from "../../utils/ids.js";

export class SessionService {
  constructor({ repo, plannerService, planRevisionService, recommendService, traceService, executeService, skillUsageService, skillLibraryService, gameStateService, artifactService = null }) {
    this.repo = repo;
    this.plannerService = plannerService;
    this.planRevisionService = planRevisionService;
    this.recommendService = recommendService;
    this.traceService = traceService;
    this.executeService = executeService;
    this.skillUsageService = skillUsageService;
    this.skillLibraryService = skillLibraryService;
    this.gameStateService = gameStateService;
    this.artifactService = artifactService;
  }

  async createTask(question) {
    const clean = question.trim();
    if (!clean) throw new Error("question is required");
    const task = this.repo.upsert("tasks", createTask(clean));
    this.recommendService.prepareTaskWorkspace(task.id, clean);
    const goals = await this.plannerService.plan(clean);
    const revision = this.planRevisionService.create({ taskId: task.id, source: "planner", goals });
    const subtasks = await this.createSubtasksForPlan(task.id, revision.id, goals);
    this.repo.update("tasks", task.id, {
      subtask_ids: subtasks.map((subtask) => subtask.id),
      current_plan_revision_id: revision.id,
      current_subtask_index: 0,
      status: "running",
      updated_at: nowIso(),
    });
    return this.taskDetail(task.id);
  }

  taskDetail(taskId) {
    const task = this.require("tasks", taskId);
    const subtasks = this.currentSubtasks(task).map((subtask) => ({
      ...subtask,
      candidate_skills: this.candidateSkillsForSubtask(subtask),
      stats: this.subtaskStats(subtask),
    }));
    return {
      task,
      subtasks,
      snapshots: this.repo.allBy("skill_snapshots", "task_id", taskId),
      executions: this.repo.allBy("executions", "task_id", taskId),
      feedback: this.repo.allBy("feedback", "task_id", taskId),
      artifacts: this.artifactService?.artifactsForTask(taskId) || this.repo.allBy("artifacts", "task_id", taskId),
      plan_revisions: this.repo.allBy("plan_revisions", "task_id", taskId).sort((a, b) => a.revision_number - b.revision_number),
      skill_upgrades: this.repo.allBy("skill_upgrade_events", "task_id", taskId).sort((a, b) => a.created_at.localeCompare(b.created_at)),
    };
  }

  candidateSkillsForSubtask(subtask) {
    if (Array.isArray(subtask.recommendation_cards) && subtask.recommendation_cards.length) return subtask.recommendation_cards;
    const recommendations = this.recommendService.recommend(subtask.goal, { taskId: subtask.task_id });
    const recommendationById = new Map(recommendations.map((skill) => [skill.id, skill]));
    return (subtask.candidate_skill_ids || recommendations.map((skill) => skill.id))
      .map((skillId) => recommendationById.get(skillId) || this.repo.get("skills", skillId))
      .filter(Boolean);
  }

  async editExecutionPlan(taskId, planText) {
    const task = this.require("tasks", taskId);
    const goals = this.plannerService.parsePlanText(planText);
    if (!goals.length) throw new Error("plan_text must include at least one subtask");
    const revision = this.planRevisionService.create({ taskId, source: "user_edit", goals, previousRevisionId: task.current_plan_revision_id });
    for (const subtaskId of task.subtask_ids || []) {
      const subtask = this.repo.get("subtasks", subtaskId);
      if (subtask && !["completed", "superseded"].includes(subtask.status)) {
        this.repo.update("subtasks", subtask.id, { status: "superseded", updated_at: nowIso() });
      }
    }
    const subtasks = await this.createSubtasksForPlan(taskId, revision.id, goals);
    this.repo.update("tasks", taskId, {
      subtask_ids: subtasks.map((subtask) => subtask.id),
      current_plan_revision_id: revision.id,
      current_subtask_index: 0,
      status: "running",
      updated_at: nowIso(),
    });
    return this.taskDetail(taskId);
  }

  async createSubtasksForPlan(taskId, planRevisionId, goals) {
    return Promise.all(goals.map(async (goal, index) => {
      const subtask = createSubtask({ taskId, index: index + 1, goal, planRevisionId, status: index === 0 ? "skill_selection" : "pending" });
      const recommendations = await this.recommendService.recommendWithLlm(goal, { taskId });
      subtask.candidate_skill_ids = recommendations.map((skill) => skill.id);
      subtask.recommendation_cards = recommendations;
      return this.repo.upsert("subtasks", subtask);
    }));
  }

  async recommendForSubtask(subtaskId) {
    const subtask = this.require("subtasks", subtaskId);
    const recommendations = await this.recommendService.recommendWithLlm(subtask.goal, { taskId: subtask.task_id });
    this.repo.update("subtasks", subtaskId, { candidate_skill_ids: recommendations.map((skill) => skill.id), recommendation_cards: recommendations, status: "skill_selection", updated_at: nowIso() });
    return recommendations;
  }

  async selectSkill(subtaskId, skillId = null) {
    const subtask = this.require("subtasks", subtaskId);
    const recommendations = await this.recommendService.recommendWithLlm(subtask.goal, { taskId: subtask.task_id });
    const selected = skillId || recommendations[0].id;
    const selectedRecommendation = recommendations.find((skill) => skill.id === selected);
    this.recommendService.snapshotSelectedSkill({
      taskId: subtask.task_id,
      subtaskId,
      skillId: selected,
      recommendationScore: selectedRecommendation?.recommendation_score ?? null,
    });
    const selectedSkill = selected === "__no_skill__" ? null : this.repo.get("skills", selected);
    const recommendedSkillIds = recommendations.map((skill) => skill.id);
    const selectedRank = recommendedSkillIds.indexOf(selected) + 1;
    const selectedAt = nowIso();
    const selectionLog = [
      ...(subtask.skill_selection_log || []),
      {
        selection_index: (subtask.skill_selection_log || []).length + 1,
        selected_at: selectedAt,
        recommended_skill_ids: recommendedSkillIds,
        system_top1_skill_id: recommendedSkillIds[0] || null,
        selected_skill_id: selected === "__no_skill__" ? null : selected,
        selected_skill_rank: selectedRank > 0 ? selectedRank : null,
        skill_version: selectedSkill?.version || null,
      },
    ];
    return this.repo.update("subtasks", subtaskId, {
      selected_skill_id: selected === "__no_skill__" ? null : selected,
      selected_skill_version: selectedSkill?.version || null,
      skill_selection_log: selectionLog,
      status: "skill_selection",
      updated_at: selectedAt,
    });
  }

  updateSkillUsage(subtaskId, payload) {
    return this.skillUsageService.updateSkillUsage(subtaskId, payload);
  }

  startExecution(subtaskId, skillId = null) {
    return this.executeService.startExecution(subtaskId, skillId);
  }

  async submitFeedback(subtaskId, payload) {
    const result = await this.traceService.submitFeedback(subtaskId, payload);
    if (result.subtask.status === "completed") result.task = await this.advanceTask(result.subtask.task_id);
    else result.task = this.require("tasks", result.subtask.task_id);
    return result;
  }

  submitFinalEvaluation(taskId, payload) {
    const useful = String(payload.useful || "").toLowerCase();
    const goalMatch = String(payload.goal_match || "").toLowerCase();
    const accepted = payload.accepted ?? !(["no", "bad", "false"].includes(useful) || ["no", "bad", "false"].includes(goalMatch));
    const final = this.repo.upsert("final_evaluations", {
      id: `final_eval_${Date.now()}`,
      task_id: taskId,
      accepted,
      useful: String(payload.useful || ""),
      goal_match: String(payload.goal_match || ""),
      improve_next_time: String(payload.improve_next_time || ""),
      most_helpful: String(payload.most_helpful || ""),
      unnecessary_or_wrong: String(payload.unnecessary_or_wrong || ""),
      created_at: nowIso(),
    });
    if (!accepted) {
      const task = this.resetTaskForRerun(taskId, final.id);
      return { task, final_evaluation: final, action: "rerun_from_start", detail: this.taskDetail(taskId) };
    }
    const task = this.repo.update("tasks", taskId, { status: "completed", final_evaluation_id: final.id, global_review: this.globalSkillUpdateReview(taskId), updated_at: nowIso() });
    return { task, final_evaluation: final, global_review: task.global_review };
  }

  terminateTask(taskId, payload = {}) {
    const task = this.require("tasks", taskId);
    for (const subtask of this.currentSubtasks(task)) {
      if (!["completed", "superseded"].includes(subtask.status)) {
        this.repo.update("subtasks", subtask.id, {
          status: "terminated",
          checkpoint: {
            ...(subtask.checkpoint || {}),
            terminated_reason: payload.reason || "user_terminated",
            terminated_at: nowIso(),
          },
          updated_at: nowIso(),
        });
      }
      if (subtask.execution_id) {
        const execution = this.repo.get("executions", subtask.execution_id);
        if (execution && execution.status === "running") {
          this.repo.update("executions", execution.id, {
            status: "terminated",
            ended_at: nowIso(),
            error: payload.reason || "user_terminated",
          });
        }
      }
    }
    this.repo.update("tasks", taskId, {
      status: "terminated",
      terminated_reason: payload.reason || "user_terminated",
      updated_at: nowIso(),
    });
    return this.taskDetail(taskId);
  }

  resetTaskForRerun(taskId, finalEvaluationId) {
    const task = this.require("tasks", taskId);
    const subtasks = this.currentSubtasks(task);
    subtasks.forEach((subtask, index) => {
      const recommendations = this.recommendService.recommend(subtask.goal, { taskId });
      this.repo.update("subtasks", subtask.id, {
        status: index === 0 ? "skill_selection" : "pending",
        candidate_skill_ids: recommendations.map((skill) => skill.id),
        selected_skill_id: null,
        selected_skill_version: null,
        skill_selection_log: [],
        execution_id: null,
        result: null,
        user_answer: null,
        summary: {},
        checkpoint: {},
        enhancement_tags: [],
        updated_at: nowIso(),
      });
    });
    return this.repo.update("tasks", taskId, {
      status: "running",
      current_subtask_index: 0,
      final_result: null,
      final_evaluation_id: finalEvaluationId,
      rerun_count: (task.rerun_count || 0) + 1,
      updated_at: nowIso(),
    });
  }

  async advanceTask(taskId) {
    const task = this.require("tasks", taskId);
    const subtasks = this.currentSubtasks(task);
    const completed = subtasks.filter((subtask) => subtask.status === "completed");
    if (completed.length === subtasks.length) {
      return this.repo.update("tasks", taskId, { status: "awaiting_final_evaluation", final_result: composeFinalResult(subtasks), updated_at: nowIso() });
    }
    const nextIndex = completed.length;
    const next = subtasks[nextIndex];
    if (next) {
      const recommendations = await this.recommendService.recommendWithLlm(next.goal, { taskId });
      this.repo.update("subtasks", next.id, { status: "skill_selection", candidate_skill_ids: recommendations.map((skill) => skill.id), recommendation_cards: recommendations, updated_at: nowIso() });
    }
    return this.repo.update("tasks", taskId, { status: "running", current_subtask_index: nextIndex, updated_at: nowIso() });
  }

  skillLibrary(taskId = null) {
    return this.skillLibraryService.view(taskId);
  }

  unityState(taskId) {
    return this.gameStateService.unityState(taskId, this.taskDetail(taskId));
  }

  artifacts(taskId) {
    this.require("tasks", taskId);
    return { artifacts: this.artifactService?.artifactsForTask(taskId) || this.repo.allBy("artifacts", "task_id", taskId) };
  }

  artifactDownload(artifactId) {
    return this.artifactService.readArtifact(artifactId);
  }

  artifactPreview(artifactId) {
    return this.artifactService.renderArtifactPreview(artifactId);
  }

  currentSubtasks(task) {
    return (task.subtask_ids || []).map((id) => this.repo.get("subtasks", id)).filter(Boolean).sort((a, b) => a.index - b.index);
  }

  subtaskStats(subtask) {
    const executions = this.repo.allBy("executions", "subtask_id", subtask.id);
    const traceCount = executions.reduce((sum, execution) => sum + this.repo.allBy("traces", "execution_id", execution.id).length, 0);
    const feedbackCount = this.repo.allBy("feedback", "subtask_id", subtask.id).length;
    return {
      execution_count: executions.length,
      trace_count: traceCount,
      feedback_count: feedbackCount,
    };
  }

  globalSkillUpdateReview(taskId) {
    const feedback = this.repo.allBy("feedback", "task_id", taskId);
    const traces = this.repo.allBy("executions", "task_id", taskId).flatMap((execution) => this.repo.allBy("traces", "execution_id", execution.id));
    const upgrades = this.repo.allBy("skill_upgrade_events", "task_id", taskId);
    return { feedback_count: feedback.length, trace_count: traces.length, skill_change_records: upgrades, top_enhancement_tags: [...new Set(upgrades.flatMap((upgrade) => upgrade.enhancement_tags || []))].slice(0, 5), review_result: "MVP 自动审查完成。" };
  }

  require(collection, id) {
    const item = this.repo.get(collection, id);
    if (!item) throw new Error(`${collection}:${id} not found`);
    return item;
  }
}

function composeFinalResult(subtasks) {
  const answers = subtasks.map((subtask) => subtask.user_answer || subtask.result).filter(Boolean);
  if (!answers.length) return "";
  return [...answers].reverse().find((answer) => answer.includes("简单去哪玩推荐") || answer.includes("首选：")) || answers.at(-1);
}

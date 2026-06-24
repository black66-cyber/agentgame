export class SkillLibraryService {
  constructor(repo) {
    this.repo = repo;
  }

  view(taskId = null) {
    const skills = this.repo
      .list("skills")
      .filter((skill) => skill.id !== "__no_skill__")
      .filter((skill) => isVisibleInLibrary(skill, taskId));
    const cards = skills.map((skill) => {
      const metrics = this.metrics(skill.id);
      return { ...skill, library_category: category(skill, metrics, taskId), steps: steps(skill), workflow: workflow(skill), metrics };
    });
    return {
      task_id: taskId,
      categories: {
        your_skill: cards.filter((item) => item.library_category === "your_skill"),
        core: cards.filter((item) => item.library_category === "core"),
        less_used: cards.filter((item) => item.library_category === "less_used"),
        locked: cards.filter((item) => item.library_category === "locked"),
      },
      skills: cards,
    };
  }

  metrics(skillId) {
    const executions = this.repo.list("executions").filter((execution) => execution.skill_id === skillId);
    const completed = executions.filter((execution) => execution.status === "completed");
    const executionIds = new Set(executions.map((execution) => execution.id));
    const feedback = this.repo.list("feedback").filter((item) => executionIds.has(item.execution_id));
    const positive = feedback.filter((item) => ["good", "normal"].includes(item.rating) && (item.checkpoint_status || "ready") === "ready");
    const runtimes = completed.map((execution) => runtimeSeconds(execution.started_at, execution.ended_at)).filter((value) => value !== null);
    return {
      usage_count: executions.length,
      success_rate: feedback.length ? Math.round((positive.length / feedback.length) * 10000) / 100 : 0,
      stability: executions.length ? Math.round((completed.length / executions.length) * 10000) / 100 : 0,
      avg_runtime: runtimes.length ? Math.round((runtimes.reduce((sum, value) => sum + value, 0) / runtimes.length) * 100) / 100 : 0,
    };
  }
}

function isVisibleInLibrary(skill, taskId) {
  if (skill.scope === "global_seed") return true;
  if (!taskId) return false;
  if (skill.task_id !== taskId) return false;
  if (String(skill.source_path || skill.location || "").includes("seedskill_")) return false;
  return true;
}

export class OptimizeSkillService {
  constructor(recommendService) {
    this.recommendService = recommendService;
  }

  optimize(input) {
    return this.recommendService.optimizeCachedSkill(input);
  }
}

export class TraceToSkillService {
  constructor(recommendService) {
    this.recommendService = recommendService;
  }

  distill(input) {
    return this.recommendService.traceToSkillPatch(input);
  }
}

function category(skill, metrics, taskId) {
  if (skill.status === "locked") return "locked";
  if (taskId && skill.scope === "task" && skill.task_id === taskId) return "your_skill";
  if (skill.scope === "global_seed") return "core";
  if ((metrics.usage_count || 0) <= 1) return "less_used";
  return "your_skill";
}

function steps(skill) {
  if (skill.origin === "trace_distilled") return ["Replay useful trace pattern", "Apply distilled workflow", "Collect checkpoint feedback"];
  if (skill.origin === "generated_for_task") return ["Understand subtask goal", "Choose task-specific actions", "Generate traceable output"];
  return ["Read task context", "Apply skill output contract", "Return result and trace"];
}

function workflow(skill) {
  return ["Skill recommendation", skill.algorithm_metadata?.algorithm || "manual_or_seed", "Execution trace", "Checkpoint feedback", "Skill evolution"];
}

function runtimeSeconds(startedAt, endedAt) {
  if (!startedAt || !endedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return (end - start) / 1000;
}

import { newId, nowIso } from "../utils/ids.js";

export function createExecution({
  taskId,
  subtaskId,
  skillId,
  skillVersion = null,
  recommendedSkillIds = [],
  systemTop1SkillId = null,
  selectedSkillRank = null,
}) {
  return {
    id: newId("execution"),
    task_id: taskId,
    subtask_id: subtaskId,
    skill_id: skillId,
    skill_version: skillVersion,
    recommended_skill_ids: recommendedSkillIds,
    system_top1_skill_id: systemTop1SkillId,
    selected_skill_rank: selectedSkillRank,
    status: "running",
    actor: "openclaw-agent",
    trace_ids: [],
    started_at: nowIso(),
    ended_at: null,
    result: null,
    error: null,
    execution_success: null,
    result_valid: null,
    fallback_used: false,
    execution_mode: null,
    repair_log: [],
  };
}

import { newId, nowIso } from "../utils/ids.js";

export function createSkill({
  id = newId("skill"),
  name,
  description,
  tags = [],
  version = 1,
  scope = "global_seed",
  taskId = null,
  subtaskId = null,
  parentSkillId = null,
  origin = "seed",
  sourcePath = null,
  content = "",
  algorithmMetadata = {},
  activationCondition = "",
  location = "",
  skillType = "user_task",
  recommendedForUserTasks = true,
}) {
  return {
    id,
    name,
    description,
    tags,
    version,
    scope,
    task_id: taskId, //为什么skill会和subtask相关？
    subtask_id: subtaskId,
    parent_skill_id: parentSkillId,
    origin,
    status: "active",
    quality_score: 0,
    usage_count: 0,
    success_rate: 0,
    stability: 0,
    avg_runtime: 0,
    activation_condition: activationCondition,
    location,
    source_path: sourcePath,
    content,
    skill_type: skillType,
    recommended_for_user_tasks: recommendedForUserTasks,
    algorithm_metadata: algorithmMetadata,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

export function createSkillSnapshot({ taskId, skill, cachePath, snapshotType = "task_start", recommendationScore = null }) {
  return {
    id: newId("snapshot"),
    task_id: taskId,
    skill_id: skill.id,
    skill_version: skill.version || 1,
    content: skill.content || "",
    cache_path: cachePath,
    snapshot_type: snapshotType,
    source_skill_id: skill.parent_skill_id || null,
    subtask_id: skill.subtask_id || null,
    recommendation_score: recommendationScore,
    created_at: nowIso(),
  };
}

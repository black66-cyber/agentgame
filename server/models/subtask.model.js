import { newId, nowIso } from "../utils/ids.js";

export function createSubtask({ taskId, index, goal, planRevisionId, status = "pending" }) {
  return {
    id: newId("subtask"),
    task_id: taskId,
    index,
    goal,
    plan_revision_id: planRevisionId,
    status,
    candidate_skill_ids: [],
    selected_skill_id: null,
    selected_skill_version: null,
    skill_selection_log: [],
    skill_usage_policy: {},
    execution_id: null,
    result: null,
    user_answer: null,
    summary: {},
    checkpoint: {},
    enhancement_tags: [],
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

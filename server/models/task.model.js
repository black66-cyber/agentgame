import { newId, nowIso } from "../utils/ids.js";

export function createTask(question) {
  return {
    id: newId("task"),
    question,
    status: "planning",
    subtask_ids: [],
    current_subtask_index: 0,
    current_plan_revision_id: null,
    final_evaluation_id: null,
    final_result: null,
    global_review: {},
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

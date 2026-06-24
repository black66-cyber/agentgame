import { newId, nowIso } from "../utils/ids.js";

export function createPlanRevision({ taskId, revisionNumber, source, goals, previousRevisionId = null }) {
  return {
    id: newId("planrev"),
    task_id: taskId,
    revision_number: revisionNumber,
    source,
    plan_text: goals.map((goal, index) => `${index + 1}. ${goal}`).join("\n"),
    subtask_goals: goals,
    previous_revision_id: previousRevisionId,
    created_at: nowIso(),
  };
}


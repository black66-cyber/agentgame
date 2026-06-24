import { newId, nowIso } from "../utils/ids.js";

export function createExecution({ taskId, subtaskId, skillId }) {
  return {
    id: newId("execution"),
    task_id: taskId,
    subtask_id: subtaskId,
    skill_id: skillId,
    status: "running",
    actor: "openclaw-agent",
    trace_ids: [],
    started_at: nowIso(),
    ended_at: null,
    result: null,
    error: null,
    repair_log: [],
  };
}


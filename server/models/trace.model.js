import { newId, nowIso } from "../utils/ids.js";

export function createTrace({ executionId, stepIndex, thinkingSummary, action, characterState, payload = {} }) {
  return {
    id: newId("trace"),
    execution_id: executionId,
    step_index: stepIndex,
    thinking_summary: thinkingSummary,
    action,
    character_state: characterState,
    event_type: "thinking_action",
    payload,
    created_at: nowIso(),
  };
}


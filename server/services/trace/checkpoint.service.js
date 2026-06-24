export function classifyCheckpoint(checkpointStatus, checkpointReasons = []) {
  if (checkpointStatus !== "ready") return `checkpoint_not_ready:${checkpointReasons.join(",") || "unspecified"}`;
  return "checkpoint_ready";
}

export function checkpointPatch({ checkpointStatus, checkpointReasons = [], refinementInstructions = "", feedbackId }) {
  return {
    status: checkpointStatus,
    reasons: checkpointReasons,
    refinement_instructions: refinementInstructions,
    feedback_id: feedbackId,
    updated_at: new Date().toISOString(),
  };
}


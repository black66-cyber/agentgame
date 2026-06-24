import { newId, nowIso } from "../utils/ids.js";

export function createSkillUpgradeEvent({ taskId, subtaskId, feedbackId, skillId, mode, beforeSummary, afterSummary, enhancementTags, upgradeDetails, reason, sourceFeedback }) {
  return {
    id: newId("upgrade"),
    task_id: taskId,
    subtask_id: subtaskId,
    feedback_id: feedbackId,
    skill_id: skillId,
    mode,
    before_summary: beforeSummary,
    after_summary: afterSummary,
    enhancement_tags: enhancementTags,
    upgrade_details: upgradeDetails,
    reason,
    source_feedback: sourceFeedback,
    created_at: nowIso(),
  };
}

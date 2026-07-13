import { nowIso } from "../../utils/ids.js";

export class SkillUsageService {
  constructor(repo) {
    this.repo = repo;
  }

  updateSkillUsage(subtaskId, { skillId, mustUseFirst = true, instructions = "" }) {
    const skill = this.repo.get("skills", skillId);
    if (!skill) throw new Error(`skills:${skillId} not found`);
    const subtask = this.repo.get("subtasks", subtaskId);
    if (!subtask) throw new Error(`subtasks:${subtaskId} not found`);
    const selectedAt = nowIso();
    const recommendedSkillIds = subtask.candidate_skill_ids || [];
    const selectedRank = recommendedSkillIds.indexOf(skillId) + 1;
    return this.repo.update("subtasks", subtaskId, {
      selected_skill_id: skillId,
      selected_skill_version: skill.version || 1,
      skill_selection_log: [
        ...(subtask.skill_selection_log || []),
        {
          selection_index: (subtask.skill_selection_log || []).length + 1,
          selected_at: selectedAt,
          recommended_skill_ids: recommendedSkillIds,
          system_top1_skill_id: recommendedSkillIds[0] || null,
          selected_skill_id: skillId,
          selected_skill_rank: selectedRank > 0 ? selectedRank : null,
          skill_version: skill.version || 1,
          source: "skill_usage_policy",
        },
      ],
      skill_usage_policy: {
        mode: mustUseFirst ? "must_use_first" : "preferred",
        skill_id: skillId,
        instructions,
        updated_at: selectedAt,
      },
      status: subtask.status === "pending" ? "skill_selection" : subtask.status,
      updated_at: selectedAt,
    });
  }
}

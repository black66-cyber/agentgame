import { nowIso } from "../../utils/ids.js";

export class SkillUsageService {
  constructor(repo) {
    this.repo = repo;
  }

  updateSkillUsage(subtaskId, { skillId, mustUseFirst = true, instructions = "" }) {
    if (!this.repo.get("skills", skillId)) throw new Error(`skills:${skillId} not found`);
    const subtask = this.repo.get("subtasks", subtaskId);
    if (!subtask) throw new Error(`subtasks:${subtaskId} not found`);
    return this.repo.update("subtasks", subtaskId, {
      selected_skill_id: skillId,
      skill_usage_policy: {
        mode: mustUseFirst ? "must_use_first" : "preferred",
        skill_id: skillId,
        instructions,
        updated_at: nowIso(),
      },
      status: subtask.status === "pending" ? "skill_selection" : subtask.status,
      updated_at: nowIso(),
    });
  }
}


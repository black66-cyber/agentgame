export class SkillRepository {
  constructor(repo) {
    this.repo = repo;
  }

  allSkills() {
    return this.repo.list("skills");
  }

  getSkill(skillId) {
    return this.repo.get("skills", skillId);
  }

  saveSkill(skill) {
    return this.repo.upsert("skills", skill);
  }

  taskSkills(taskId) {
    return this.allSkills().filter((skill) => skill.scope === "task" && skill.task_id === taskId && skill.status !== "archived");
  }
}


import { createPlanRevision } from "../../models/plan-revision.model.js";

export class PlanRevisionService {
  constructor(repo) {
    this.repo = repo;
  }

  create({ taskId, source, goals, previousRevisionId = null }) {
    const revisionNumber = this.repo.allBy("plan_revisions", "task_id", taskId).length + 1;
    const revision = createPlanRevision({ taskId, revisionNumber, source, goals, previousRevisionId });
    return this.repo.upsert("plan_revisions", revision);
  }
}


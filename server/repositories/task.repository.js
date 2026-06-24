export class TaskRepository {
  constructor(repo) {
    this.repo = repo;
  }

  getTask(taskId) {
    return this.repo.get("tasks", taskId);
  }

  saveTask(task) {
    return this.repo.upsert("tasks", task);
  }

  updateTask(taskId, patch) {
    return this.repo.update("tasks", taskId, patch);
  }

  subtasksForTask(taskId) {
    return this.repo.allBy("subtasks", "task_id", taskId).sort((a, b) => a.index - b.index);
  }
}


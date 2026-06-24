export class FeedbackRepository {
  constructor(repo) {
    this.repo = repo;
  }

  feedbackForTask(taskId) {
    return this.repo.allBy("feedback", "task_id", taskId);
  }

  saveFeedback(feedback) {
    return this.repo.upsert("feedback", feedback);
  }
}


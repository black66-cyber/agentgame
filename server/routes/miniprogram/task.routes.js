export function registerTaskRoutes(router, { taskController }) {
  router.post("/api/tasks", taskController.createTask);
  router.get("/api/tasks/:taskId", taskController.getTask);
  router.post("/api/tasks/:taskId/plan", taskController.editPlan);
  router.post("/api/tasks/:taskId/terminate", taskController.terminateTask);
  router.post("/api/tasks/:taskId/final-evaluation", taskController.finalEvaluation);
  router.get("/api/tasks/:taskId/artifacts", taskController.artifacts);
  router.post("/api/task/end", taskController.endTask);
  router.get("/api/artifacts/:artifactId/download", taskController.downloadArtifact);
  router.get("/api/artifacts/:artifactId/view", taskController.viewArtifact);

  router.get("/api/subtasks/:subtaskId/recommendations", taskController.recommendations);
  router.post("/api/subtasks/:subtaskId/select-skill", taskController.selectSkill);
  router.post("/api/subtasks/:subtaskId/skill-usage", taskController.updateSkillUsage);
  router.post("/api/subtasks/:subtaskId/execute", taskController.execute);

  router.get("/api/executions/:executionId/stream", taskController.streamExecution);
}

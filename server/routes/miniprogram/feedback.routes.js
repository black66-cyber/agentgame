export function registerFeedbackRoutes(router, { feedbackController }) {
  router.post("/api/subtasks/:subtaskId/feedback", feedbackController.submitFeedback);
}

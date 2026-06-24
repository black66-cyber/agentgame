export function registerOpenClawDevRoutes(router, { openClawController }) {
  router.get("/api/skills", openClawController.skills);
  router.get("/api/skill-library", openClawController.skillLibrary);
  router.get("/api/llm/status", openClawController.llmStatus);
}

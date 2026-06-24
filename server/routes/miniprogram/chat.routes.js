export function registerChatRoutes(router, { chatController }) {
  router.post("/api/chat", chatController.submitQuestion);
}

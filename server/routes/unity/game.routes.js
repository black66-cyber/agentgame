export function registerGameRoutes(router, { gameController }) {
  router.get("/api/unity/manifest", gameController.unityManifest);
  router.get("/api/unity/state/:taskId", gameController.unityState);
}

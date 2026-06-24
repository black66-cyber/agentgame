import { Router } from "./utils/router.js";
import { registerChatRoutes } from "./routes/miniprogram/chat.routes.js";
import { registerTaskRoutes } from "./routes/miniprogram/task.routes.js";
import { registerFeedbackRoutes } from "./routes/miniprogram/feedback.routes.js";
import { registerGameRoutes } from "./routes/unity/game.routes.js";
import { registerUnityWebsocketRoutes } from "./routes/unity/websocket.js";
import { registerOpenClawDevRoutes } from "./routes/dev/openclaw.routes.js";

export function createApp(controllers) {
  const router = new Router();

  registerChatRoutes(router, controllers);
  registerTaskRoutes(router, controllers);
  registerFeedbackRoutes(router, controllers);
  registerGameRoutes(router, controllers);
  registerUnityWebsocketRoutes(router, controllers);
  registerOpenClawDevRoutes(router, controllers);

  return router;
}

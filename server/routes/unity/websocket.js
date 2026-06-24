import { sendJson } from "../../utils/http.js";

export function registerUnityWebsocketRoutes(router) {
  router.get("/api/unity/websocket", ({ res }) => {
    sendJson(res, {
      status: "planned",
      transport_now: "polling+sse",
      transport_next: "websocket",
      current_endpoints: {
        state: "/api/unity/state/:taskId",
        execution_stream: "/api/executions/:executionId/stream",
      },
      unity_event_contract: [
        "task_state_changed",
        "skill_card_selected",
        "execution_trace",
        "checkpoint_waiting",
        "skill_upgrade",
      ],
    });
  });
}

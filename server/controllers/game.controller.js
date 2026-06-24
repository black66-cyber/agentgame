import { sendJson } from "../utils/http.js";
import { toUnityManifest } from "../adapters/unity.adapter.js";

export class GameController {
  constructor(sessionService) {
    this.sessionService = sessionService;
  }

  unityState = ({ res, params }) => {
    sendJson(res, this.sessionService.unityState(params.taskId));
  };

  unityManifest = ({ res }) => {
    sendJson(res, toUnityManifest());
  };
}


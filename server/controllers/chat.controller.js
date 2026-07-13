import { sendJson } from "../utils/http.js";
import { requireQuestion } from "../schemas/task.schema.js";

export class ChatController {
  constructor(sessionService) {
    this.sessionService = sessionService;
  }

  submitQuestion = async ({ res, body }) => {
    const question = requireQuestion(body);
    sendJson(res, await this.sessionService.createTask(question), 201);
  };
}

import { sendJson } from "../utils/http.js";
import { normalizeFeedback } from "../schemas/feedback.schema.js";

export class FeedbackController {
  constructor(sessionService) {
    this.sessionService = sessionService;
  }

  submitFeedback = async ({ res, params, body }) => {
    sendJson(res, await this.sessionService.submitFeedback(params.subtaskId, normalizeFeedback(body)));
  };
}

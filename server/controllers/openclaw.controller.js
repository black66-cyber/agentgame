import { sendJson } from "../utils/http.js";

export class OpenClawController {
  constructor({ recommendService, sessionService, llmAdapter, openClawAdapter }) {
    this.recommendService = recommendService;
    this.sessionService = sessionService;
    this.llmAdapter = llmAdapter;
    this.openClawAdapter = openClawAdapter;
  }

  skills = ({ res }) => {
    sendJson(res, { skills: this.recommendService.allSkills() });
  };

  skillLibrary = ({ res, query }) => {
    sendJson(res, this.sessionService.skillLibrary(query.task_id || null));
  };

  llmStatus = ({ res }) => {
    sendJson(res, { ...this.llmAdapter.status(), openclaw: this.openClawAdapter.status() });
  };
}

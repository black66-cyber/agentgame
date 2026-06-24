import { sendJson, sseHeaders } from "../utils/http.js";
import { requirePlanText, requireQuestion } from "../schemas/task.schema.js";
import { executionChannel } from "../events/execution-events.js";

export class TaskController {
  constructor({ sessionService, eventBus }) {
    this.sessionService = sessionService;
    this.eventBus = eventBus;
  }

  createTask = ({ res, body }) => {
    sendJson(res, this.sessionService.createTask(requireQuestion(body)), 201);
  };

  getTask = ({ res, params }) => {
    sendJson(res, this.sessionService.taskDetail(params.taskId));
  };

  editPlan = ({ res, params, body }) => {
    sendJson(res, this.sessionService.editExecutionPlan(params.taskId, requirePlanText(body)));
  };

  terminateTask = ({ res, params, body }) => {
    sendJson(res, this.sessionService.terminateTask(params.taskId, body));
  };

  recommendations = ({ res, params }) => {
    sendJson(res, { recommendations: this.sessionService.recommendForSubtask(params.subtaskId) });
  };

  selectSkill = ({ res, params, body }) => {
    sendJson(res, { subtask: this.sessionService.selectSkill(params.subtaskId, body.skill_id) });
  };

  updateSkillUsage = ({ res, params, body }) => {
    sendJson(res, {
      subtask: this.sessionService.updateSkillUsage(params.subtaskId, {
        skillId: body.skill_id,
        mustUseFirst: body.must_use_first ?? true,
        instructions: body.instructions || "",
      }),
    });
  };

  execute = ({ res, params, body }) => {
    sendJson(res, { execution: this.sessionService.startExecution(params.subtaskId, body.skill_id) }, 201);
  };

  streamExecution = ({ res, params }) => {
    sseHeaders(res);
    const channel = executionChannel(params.executionId);
    const write = (payload) => {
      res.write(`event: ${payload.event}\n`);
      res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
      if (payload.event === "execution_complete") {
        this.eventBus.off(channel, write);
        res.end();
      }
    };
    this.eventBus.on(channel, write);
    res.on("close", () => this.eventBus.off(channel, write));
  };

  finalEvaluation = ({ res, params, body }) => {
    sendJson(res, this.sessionService.submitFinalEvaluation(params.taskId, body));
  };

  endTask = ({ res, body }) => {
    sendJson(res, this.sessionService.submitFinalEvaluation(body.task_id, body));
  };

  artifacts = ({ res, params }) => {
    sendJson(res, this.sessionService.artifacts(params.taskId));
  };

  downloadArtifact = ({ res, params }) => {
    const { artifact, body } = this.sessionService.artifactDownload(params.artifactId);
    res.writeHead(200, {
      "Content-Type": artifact.mime_type || "application/octet-stream",
      "Content-Length": body.length,
      "Content-Disposition": contentDisposition("attachment", artifact.filename || "openclaw-generated.pptx"),
      "Access-Control-Allow-Origin": "*",
    });
    res.end(body);
  };

  viewArtifact = ({ res, params }) => {
    const download = this.sessionService.artifactDownload(params.artifactId);
    if (download.artifact.type === "presentation") {
      res.writeHead(200, {
        "Content-Type": download.artifact.mime_type || "application/octet-stream",
        "Content-Length": download.body.length,
        "Content-Disposition": contentDisposition("inline", download.artifact.filename || "openclaw-generated.pptx"),
        "Access-Control-Allow-Origin": "*",
      });
      res.end(download.body);
      return;
    }
    const body = Buffer.from(this.sessionService.artifactPreview(params.artifactId));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": body.length,
      "Access-Control-Allow-Origin": "*",
    });
    res.end(body);
  };
}

function contentDisposition(disposition, filename) {
  const fallback = String(filename || "openclaw-generated.pptx").replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

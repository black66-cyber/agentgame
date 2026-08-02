import { sendJson, sseHeaders } from "../utils/http.js";
import { requirePlanText, requireQuestion } from "../schemas/task.schema.js";
import { executionChannel } from "../events/execution-events.js";

export class TaskController {
  constructor({ sessionService, eventBus }) {
    this.sessionService = sessionService;
    this.eventBus = eventBus;
  }

  createTask = async ({ res, body }) => {
    sendJson(res, await this.sessionService.createTask(requireQuestion(body)), 201);
  };

  getTask = ({ res, params }) => {
    sendJson(res, this.sessionService.taskDetail(params.taskId));
  };

  editPlan = async ({ res, params, body }) => {
    sendJson(res, await this.sessionService.editExecutionPlan(params.taskId, requirePlanText(body)));
  };

  terminateTask = ({ res, params, body }) => {
    sendJson(res, this.sessionService.terminateTask(params.taskId, body));
  };

  recommendations = async ({ res, params }) => {
    sendJson(res, { recommendations: await this.sessionService.recommendForSubtask(params.subtaskId) });
  };

  selectSkill = async ({ res, params, body }) => {
    sendJson(res, { subtask: await this.sessionService.selectSkill(params.subtaskId, body.skill_id) });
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
    this.replayExecutionState(params.executionId, write);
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

TaskController.prototype.replayExecutionState = function replayExecutionState(executionId, write) {
  const repo = this.sessionService?.repo;
  if (!repo) return;
  const execution = repo.get("executions", executionId);
  if (!execution) return;
  for (const traceId of execution.trace_ids || []) {
    const trace = repo.get("traces", traceId);
    if (trace) write({ event: "trace", data: trace });
  }
  if (execution.status !== "running") {
    write({ event: "execution_complete", data: execution });
  }
};

function contentDisposition(disposition, filename) {
  const fallback = String(filename || "openclaw-generated.pptx").replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
